import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { put, del } from '@vercel/blob';
import { ROOT, AppError } from './config.mjs';
import { digest } from './store.mjs';

const BLOB_HOST=/^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/i;
export const isBlobURL=value=>{try{const url=new URL(value);return url.protocol==='https:' && BLOB_HOST.test(url.hostname);}catch{return false;}};

// Onde os PDFs enviados ficam: Vercel Blob (produção) ou dataDir/uploads (desenvolvimento e testes).
function documentFiles(config) {
  if(config.blobToken)return {
    async save(id,bytes){const blob=await put(`editais/${id}.pdf`,bytes,{access:'public',contentType:'application/pdf',addRandomSuffix:true,token:config.blobToken});return {kind:'blob',path:blob.url};},
    async remove(storage){if(storage.kind==='blob')await del(storage.path,{token:config.blobToken}).catch(()=>{});}
  };
  return {
    async save(id,bytes){await fs.writeFile(path.join(config.dataDir,'uploads',id+'.pdf'),bytes,{flag:'wx'});return {kind:'upload',path:`uploads/${id}.pdf`};},
    async remove(storage){if(storage.kind==='upload')await fs.unlink(path.join(config.dataDir,storage.path)).catch(()=>{});}
  };
}

export class Uploads {
  constructor(store,notify) {this.store=store;this.config=store.config;this.notify=notify;this.files=documentFiles(this.config);this.pending=[];this.active=new Map();this.closed=false;}
  async recover() {if(this.config.serverless)return;for(const upload of await this.store.uploads())if(upload.status==='pending')this.enqueue(upload.id);}
  // Envio pelo formulário (multipart), usado localmente e para PDFs pequenos.
  async receive(file,origin) {
    if(!file || typeof file.arrayBuffer!=='function')throw new AppError(422,'Selecione um arquivo PDF.');
    if(file.size>this.config.maxUploadBytes)throw new AppError(413,'O PDF excede o limite de 50 MB.');
    return this.ingest(Buffer.from(await file.arrayBuffer()),file.name,null,origin);
  }
  // Envio direto do navegador para o Vercel Blob: o servidor só confere o arquivo já armazenado.
  async register(fields,origin) {
    if(!this.config.blobToken)throw new AppError(404,'Envio direto não está habilitado.');
    if(!isBlobURL(fields.url))throw new AppError(422,'Endereço do arquivo enviado inválido.');
    const storage={kind:'blob',path:fields.url};
    let bytes;
    try{const response=await fetch(fields.url,{signal:AbortSignal.timeout(60000)});if(!response.ok)throw new Error();bytes=Buffer.from(await response.arrayBuffer());}catch{throw new AppError(422,'Não foi possível conferir o arquivo enviado. Tente novamente.');}
    if(bytes.length>this.config.maxUploadBytes){await this.files.remove(storage);throw new AppError(413,'O PDF excede o limite de 50 MB.');}
    return this.ingest(bytes,fields.filename,storage,origin);
  }
  async ingest(bytes,name,stored,origin) {
    const filename=path.basename(String(name || 'edital.pdf').replace(/\\/g,'/')).replace(/[\r\n\0]/g,'').slice(0,180);
    const discard=()=>stored ? this.files.remove(stored) : null;
    if(!filename.toLowerCase().endsWith('.pdf') || bytes.length<20 || !bytes.subarray(0,8).toString('ascii').startsWith('%PDF-')){await discard();throw new AppError(415,'Envie um PDF válido.');}
    const hash=digest(bytes),duplicate=await this.store.duplicate(hash);if(duplicate){await discard();return {duplicate:true,record:duplicate};}
    const existing=await this.store.uploadByHash(hash);if(existing){await discard();return {duplicate:true,upload:existing};}
    const id=crypto.randomUUID(),storage=stored || await this.files.save(id,bytes);
    let upload;
    try {upload=await this.store.createUpload(id,hash,filename,bytes.length,storage);} catch(error) {
      await this.files.remove(storage);
      const raced=await this.store.uploadByHash(hash);if(raced)return {duplicate:true,upload:raced};throw error;
    }
    this.schedule(upload.id,origin);this.notify('uploads',{id:upload.id});return {upload};
  }
  schedule(id,origin) {if(this.config.serverless)this.config.background(this.analyze(id,origin));else this.enqueue(id);}
  enqueue(id) {if(this.closed || this.active.has(id) || this.pending.includes(id))return;this.pending.push(id);this.pump();}
  pump() {while(!this.closed && this.pending.length && this.active.size<this.config.analysisConcurrency){const id=this.pending.shift();const job=this.analyze(id).catch(error=>{if(!this.closed)console.error('Atlas:',error.message);}).finally(()=>{this.active.delete(id);this.pump();});this.active.set(id,job);}}
  async analyze(id,origin) {
    const upload=await this.store.upload(id);if(!upload || upload.status==='included')return;
    await this.store.updateUpload(id,'processing');this.notify('uploads',{id});
    try {
      const document=await this.store.document(upload.document_id);
      const analysis=document.storage_kind==='blob' ? await this.remoteAnalysis(document.storage_path,upload.filename,origin) : await this.localAnalysis(this.store.documentPath(document),upload.filename);
      if(this.closed)return;
      if(!analysis || analysis.error)throw new Error(analysis?.error || 'Não foi possível concluir a leitura.');
      await this.store.updateUpload(id,'review',analysis);
      if(!analysis.needs_review){const record=await this.store.saveUpload(id,analysis,true);this.notify('acervo',{id:record.id});}
    } catch(error) {
      if(this.closed)return;
      await this.store.updateUpload(id,'failed',null,error.message.includes('ENOENT') ? 'O leitor de PDF não está disponível no servidor.' : error.message.slice(0,240));
    }
    this.notify('uploads',{id});
  }
  // Leitor em Python executado como função da Vercel (api/analisar.py).
  async remoteAnalysis(url,filename,origin) {
    if(!origin)throw new Error('Leitura interrompida; use "Tentar novamente".');
    const response=await fetch(new URL('/api/analisar',origin),{method:'POST',headers:{'Content-Type':'application/json','X-Atlas-Key':this.config.analyzerKey},body:JSON.stringify({url,filename}),signal:AbortSignal.timeout(this.config.analysisTimeoutMs)});
    let data;try{data=await response.json();}catch{throw new Error(`O leitor de PDF respondeu ${response.status}.`);}
    if(!response.ok && !data.error)throw new Error(`O leitor de PDF respondeu ${response.status}.`);
    return data;
  }
  localAnalysis(target,filename) {
    return new Promise((resolve,reject)=>{
      const child=spawn(this.config.python,[path.join(ROOT,'backend','analisar_pdf.py'),target,'--filename',filename],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});
      let stdout='',finished=false;
      child.stdout.on('data',data=>{stdout+=data.toString('utf8');if(stdout.length>150000)child.kill();});child.stderr.on('data',()=>{});
      const timer=setTimeout(()=>child.kill(),this.config.analysisTimeoutMs);
      const finish=error=>{if(finished)return;finished=true;clearTimeout(timer);if(error)return reject(error);try{resolve(JSON.parse(stdout));}catch{reject(new Error('Não foi possível concluir a leitura.'));}};
      child.on('error',finish);child.on('close',()=>finish());
      this.children ||= new Set();this.children.add(child);child.on('close',()=>this.children.delete(child));
    });
  }
  async retry(id,origin) {
    const upload=await this.store.upload(id);if(!upload)throw new AppError(404,'Envio não encontrado.');if(upload.status==='included')throw new AppError(409,'Este envio já está no acervo.');
    await this.store.updateUpload(id,'pending');this.schedule(id,origin);return this.store.upload(id);
  }
  close() {this.closed=true;this.pending=[];for(const child of this.children || [])child.kill();return Promise.allSettled([...this.active.values()]);}
}
