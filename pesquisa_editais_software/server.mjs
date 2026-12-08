import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { handleUpload } from '@vercel/blob/client';
import { ROOT, configuration, AppError } from './backend/config.mjs';
import { Store } from './backend/store.mjs';
import { Uploads } from './backend/uploads.mjs';
import { Sources } from './backend/sources.mjs';
import { withStatus } from './backend/status.mjs';

export const root=ROOT;
const publicFiles=new Set(['assets/atlas.css','assets/system.css','assets/atlas.js','assets/api.js','assets/system.js','assets/login.js','assets/login.css','assets/favicon.svg','assets/brazil-map.js','assets/brazil-map.css','assets/brazil-geography.json','assets/workspace.css','assets/fonts/Inter-latin.woff2','assets/blob-upload.js']);
const privateFiles=new Set(['index.html','src/Listagem_Editais_Software_Regiao_2021-2026.xlsx','src/Relatorio_Editais_Software_Regiao_2021-2026.md']);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.json':'application/json; charset=utf-8','.woff2':'font/woff2','.md':'text/plain; charset=utf-8','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
export const CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://vercel.com https://*.blob.vercel-storage.com; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";

async function body(request,limit) {
  if(Number(request.headers['content-length'])>limit){request.resume();throw new AppError(413,'O arquivo ou formulário excede o tamanho permitido.');}
  const chunks=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>limit){request.resume();throw new AppError(413,'O arquivo ou formulário excede o tamanho permitido.');}chunks.push(chunk);}return Buffer.concat(chunks);
}
async function jsonBody(request) {if(!String(request.headers['content-type'] || '').startsWith('application/json'))throw new AppError(415,'Envie um formulário JSON válido.');try{return JSON.parse((await body(request,65536)).toString('utf8'));}catch(error){if(error instanceof AppError)throw error;throw new AppError(400,'Formulário inválido.');}}
function json(response,status,data,headers={}) {response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});response.end(JSON.stringify(data));}
function tokenOf(request) {const match=String(request.headers.cookie || '').match(/(?:^|;\s*)atlas_session=([^;]+)/);return match?.[1] || '';}
function constantEqual(a,b) {if(typeof a!=='string' || typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length && crypto.timingSafeEqual(x,y);}
// Atrás de um proxy confiável (ou na Vercel), o último endereço de X-Forwarded-For é o que o proxy anexou (não pode ser forjado pelo cliente).
function clientAddress(request,config) {const socket=request.socket?.remoteAddress || 'local';if(!config.trustProxy)return socket;const forwarded=String(request.headers['x-forwarded-for'] || '').split(',').map(value=>value.trim()).filter(Boolean);return forwarded.at(-1) || socket;}
function originOf(request,config) {return config.publicURL ? new URL(config.publicURL).origin : `${config.cookieSecure ? 'https' : 'http'}://${request.headers['x-forwarded-host'] && config.trustProxy ? request.headers['x-forwarded-host'] : request.headers.host}`;}
function checkOrigin(request,config) {const origin=request.headers.origin;if(!origin)return;if(origin!==originOf(request,config))throw new AppError(403,'Origem do formulário não autorizada.');}
const encodePath=value=>'/'+String(value).replaceAll('\\','/').split('/').map(encodeURIComponent).join('/');

export async function createApp(overrides={}) {
  const config=configuration(overrides),store=await Store.open(config),clients=new Set();
  let stopping=false;
  const notify=(event,data)=>{for(const client of clients)if(!client.response.writableEnded)client.response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
  const uploads=new Uploads(store,notify),sources=new Sources(store,notify);
  await sources.init();
  const cookie=(token,expiry)=>`atlas_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${expiry ? config.sessionHours*3600 : 0}${config.cookieSecure ? '; Secure' : ''}`;
  async function handler(request,response) {
    response.setHeader('X-Content-Type-Options','nosniff');response.setHeader('Referrer-Policy','same-origin');response.setHeader('Content-Security-Policy',CSP);
    try {
      const rawPath=new URL(request.url,'http://localhost').pathname,pathname=decodeURIComponent(rawPath),method=request.method;
      if(pathname==='/health' && method==='GET')return json(response,200,{ok:!stopping,version:'1.1.0'});
      // Agendamento diário da Vercel: autenticado pelo CRON_SECRET que a própria Vercel envia.
      if(pathname==='/api/cron/sync' && method==='GET') {
        if(!config.cronSecret || !constantEqual(request.headers.authorization,`Bearer ${config.cronSecret}`))throw new AppError(401,'Agendamento não autorizado.');
        const job=await sources.run();await job.promise;return json(response,200,{job_id:job.id});
      }
      if(['POST','PUT','PATCH','DELETE'].includes(method))checkOrigin(request,config);
      if(pathname==='/api/auth/login' && method==='POST') {
        const ip=clientAddress(request,config);
        if(await store.loginBlocked(ip))throw new AppError(429,'Muitas tentativas. Aguarde alguns minutos para tentar novamente.');
        const fields=await jsonBody(request),session=await store.login(fields.username,fields.password);
        if(!session){await store.loginFailed(ip);throw new AppError(401,'Usuário ou senha incorretos.');}
        await store.loginSucceeded(ip);return json(response,200,{user:session.user,csrf:session.csrf,expires:session.expires},{'Set-Cookie':cookie(session.token,true)});
      }
      if((pathname==='/login' || pathname==='/login.html') && ['GET','HEAD'].includes(method))return sendFile(request,response,path.join(root,'login.html'));
      const relative=pathname.replace(/^\//,'');
      if(publicFiles.has(relative) && ['GET','HEAD'].includes(method))return sendFile(request,response,path.join(root,relative));
      const token=tokenOf(request),session=await store.session(token);
      if(!session){if(pathname==='/' || pathname==='/index.html'){response.writeHead(302,{Location:'/login','Cache-Control':'no-store'});return response.end();}throw new AppError(401,'Entre no Atlas para acessar o acervo.','unauthenticated');}
      if(['POST','PUT','PATCH','DELETE'].includes(method) && !constantEqual(request.headers['x-csrf-token'],session.csrf))throw new AppError(403,'A sessão do formulário expirou. Atualize a página.');
      if(pathname==='/api/auth/session' && method==='GET')return json(response,200,session);
      if(pathname==='/api/auth/logout' && method==='POST'){await store.logout(token);return json(response,200,{ok:true},{'Set-Cookie':cookie('',false)});}
      if(pathname==='/api/records' && method==='GET')return json(response,200,{records:(await store.listRecords()).map(r=>withStatus(r)),updated_at:await store.setting('changed_at'),initial_research:await store.setting('seed_imported')});
      // IDs do PNCP contêm "/" (enviada como %2F): a rota é casada no caminho ainda codificado e só o identificador é decodificado.
      const recordMatch=rawPath.match(/^\/api\/records\/([^/]+)$/),recordId=recordMatch && decodeURIComponent(recordMatch[1]);
      if(recordMatch && method==='GET'){const record=await store.record(recordId);if(!record)throw new AppError(404,'Edital não encontrado.');return json(response,200,{record:withStatus(record)});}
      if(recordMatch && method==='PUT'){const record=await store.editRecord(recordId,await jsonBody(request));notify('acervo',{id:record.id});return json(response,200,{record:withStatus(record)});}
      if(pathname==='/api/uploads' && method==='GET')return json(response,200,{uploads:await store.uploads()});
      if(pathname==='/api/uploads' && method==='POST') {
        const content=request.headers['content-type'] || '';if(!content.startsWith('multipart/form-data'))throw new AppError(415,'Selecione um arquivo PDF.');
        const raw=await body(request,config.maxUploadBytes+1024*1024);let form;
        try{form=await new Request('http://localhost/upload',{method:'POST',headers:{'Content-Type':content},body:raw}).formData();}catch{throw new AppError(400,'Não foi possível receber o arquivo.');}
        const result=await uploads.receive(form.get('file'),originOf(request,config));return json(response,result.duplicate ? 200 : 202,result);
      }
      // Envio direto ao Vercel Blob: 1) o navegador pede um token; 2) envia o PDF ao Blob; 3) registra o endereço aqui.
      if(pathname==='/api/uploads/blob-token' && method==='POST') {
        if(!config.blobToken)throw new AppError(404,'Envio direto não está habilitado.');
        const fields=await jsonBody(request);if(fields?.type!=='blob.generate-client-token')throw new AppError(400,'Solicitação de envio inválida.');
        try {
          const result=await handleUpload({body:fields,request,token:config.blobToken,onBeforeGenerateToken:async()=>({allowedContentTypes:['application/pdf'],maximumSizeInBytes:config.maxUploadBytes,addRandomSuffix:true})});
          return json(response,200,result);
        }catch{throw new AppError(400,'Não foi possível autorizar o envio do PDF.');}
      }
      if(pathname==='/api/uploads/register' && method==='POST'){const result=await uploads.register(await jsonBody(request),originOf(request,config));return json(response,result.duplicate ? 200 : 202,result);}
      const uploadMatch=pathname.match(/^\/api\/uploads\/([^/]+)(?:\/(confirm|retry))?$/);
      if(uploadMatch && method==='GET'){const upload=await store.upload(uploadMatch[1]);if(!upload)throw new AppError(404,'Envio não encontrado.');return json(response,200,{upload});}
      if(uploadMatch && method==='POST' && uploadMatch[2]==='confirm'){const record=await store.saveUpload(uploadMatch[1],await jsonBody(request));notify('uploads',{id:uploadMatch[1]});notify('acervo',{id:record.id});return json(response,200,{record:withStatus(record)});}
      if(uploadMatch && method==='POST' && uploadMatch[2]==='retry')return json(response,202,{upload:await uploads.retry(uploadMatch[1],originOf(request,config))});
      const documentMatch=pathname.match(/^\/api\/documents\/([^/]+)$/);
      if(documentMatch && ['GET','HEAD'].includes(method)){
        const document=await store.document(documentMatch[1]);if(!document)throw new AppError(404,'Documento não encontrado.');
        // Na Vercel, PDFs da pesquisa são arquivos estáticos e PDFs enviados ficam no Blob: redireciona em vez de transmitir.
        if(document.storage_kind==='blob'){response.writeHead(302,{Location:document.storage_path,'Cache-Control':'no-store'});return response.end();}
        if(document.storage_kind==='seed' && config.serverless){response.writeHead(302,{Location:encodePath(document.storage_path),'Cache-Control':'no-store'});return response.end();}
        return sendFile(request,response,store.documentPath(document),{pdf:true,filename:document.filename});
      }
      if(pathname==='/api/settings' && method==='GET')return json(response,200,{cities:store.cities,categories:store.taxonomy.map(c=>c.name),max_upload_bytes:config.maxUploadBytes,direct_upload:Boolean(config.blobToken),live_events:!config.serverless,...await sources.state()});
      if(pathname==='/api/settings' && method==='PUT') {
        const fields=await jsonBody(request);
        if(Array.isArray(fields.monitored_cities)){const ids=[...new Set(fields.monitored_cities)].filter(id=>store.cities.some(c=>c.codigo_ibge===id));if(!ids.length || ids.length>40)throw new AppError(422,'Escolha entre 1 e 40 cidades para monitorar.');await store.setSetting('monitored_cities',ids);}
        await sources.configure(fields);return json(response,200,await sources.state());
      }
      if(pathname==='/api/sync/state' && method==='GET')return json(response,200,await sources.state());
      if(pathname==='/api/sync' && method==='POST'){const job=await sources.run();config.background(job.promise);return json(response,202,{job_id:job.id});}
      if(pathname==='/api/events' && method==='GET') {
        // Sem conexões longas na Vercel: 204 faz o navegador parar de reconectar e a tela passa a consultar periodicamente.
        if(config.serverless){response.writeHead(204,{'Cache-Control':'no-store'});return response.end();}
        response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});response.write('event: ready\ndata: {}\n\n');
        const client={response,token};clients.add(client);
        const timer=setInterval(async()=>{if(!await store.session(token).catch(()=>null)){response.write('event: auth\ndata: {}\n\n');response.end();}else response.write(': keepalive\n\n');},15000);
        request.on('close',()=>{clearInterval(timer);clients.delete(client);});return;
      }
      if(pathname==='/api/export.csv' && method==='GET') {
        const headers=['Cidade','UF','Catálogo','Edital','Tipos de software','Situação','Aceita propostas','Prazo','Como participar','Link oficial'];
        const quote=value=>'"'+String(value ?? '').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
        const rows=(await store.listRecords()).map(r=>withStatus(r)).map(r=>[r.municipio,r.uf,r.catalogo,r.numero,(r.categorias || [r.categoria]).join(' / '),r.status.label,r.status.accepts_proposals===null ? 'A confirmar' : r.status.accepts_proposals ? 'Sim' : 'Não',r.prazo,r.participation?.instructions,r.url]);
        response.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="atlas-editais.csv"','Cache-Control':'no-store'});return response.end('\uFEFF'+[headers,...rows].map(row=>row.map(quote).join(';')).join('\r\n'));
      }
      if(['GET','HEAD'].includes(method) && (pathname==='/' || privateFiles.has(relative)))return sendFile(request,response,path.join(root,pathname==='/' ? 'index.html' : relative));
      throw new AppError(404,'Página não encontrada.');
    }catch(error){if(response.headersSent){response.end();return;}const code=error instanceof AppError ? error.status : error instanceof URIError ? 400 : 500;json(response,code,{error:code===500 ? 'Não foi possível concluir a operação.' : error.message,code:error.code || 'request_error'});if(code===500)console.error('Atlas:',error.message);}
  }
  const shutdown=async()=>{stopping=true;sources.close();for(const client of clients)client.response.end();await uploads.close();await sources.active?.catch(()=>{});store.close();};
  await uploads.recover();sources.start();
  return {config,store,uploads,sources,handler,shutdown};
}

export async function makeServer(overrides={}) {
  const app=await createApp(overrides);
  const server=http.createServer(app.handler);
  server.requestTimeout=240000;server.headersTimeout=30000;
  server.atlas={...app,shutdown:()=>{server.closeAllConnections?.();return new Promise(resolve=>server.close(()=>resolve())).then(app.shutdown);}};
  return server;
}

async function sendFile(request,response,target,options={}) {
  let stat;try{stat=await fs.stat(target);}catch{throw new AppError(404,'Arquivo não encontrado.');}if(!stat.isFile())throw new AppError(404,'Arquivo não encontrado.');
  const headers={'Content-Type':options.pdf ? 'application/pdf' : mime[path.extname(target)] || 'application/octet-stream','Cache-Control':'no-store','Accept-Ranges':'bytes'};
  if(options.filename)headers['Content-Disposition']=`inline; filename="edital.pdf"; filename*=UTF-8''${encodeURIComponent(options.filename)}`;
  let start=0,end=stat.size-1,code=200;
  if(request.headers.range && options.pdf) {const range=request.headers.range.match(/^bytes=(\d+)-(\d*)$/);if(!range || Number(range[1])>=stat.size){response.writeHead(416,{'Content-Range':`bytes */${stat.size}`});response.end();return;}start=Number(range[1]);end=range[2] ? Math.min(Number(range[2]),end) : end;if(end<start)throw new AppError(416,'Intervalo de leitura inválido.');code=206;headers['Content-Range']=`bytes ${start}-${end}/${stat.size}`;}
  headers['Content-Length']=end-start+1;response.writeHead(code,headers);if(request.method==='HEAD')return response.end();
  const stream=createReadStream(target,{start,end});stream.on('error',()=>response.end());stream.pipe(response);
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try{const server=await makeServer();server.listen(server.atlas.config.port,server.atlas.config.host,()=>console.log(`Atlas disponível em http://${server.atlas.config.host}:${server.atlas.config.port}`));for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.atlas.shutdown().then(()=>process.exit(0)));}catch(error){console.error(error.message);process.exitCode=1;}
}
