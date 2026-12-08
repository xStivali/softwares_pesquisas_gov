import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client/web';
import { ROOT, AppError } from './config.mjs';

export const digest = value => crypto.createHash('sha256').update(value).digest('hex');
export function passwordHash(value,salt=crypto.randomBytes(16).toString('hex')) { return salt+':'+crypto.scryptSync(value,salt,64).toString('hex'); }
export function passwordMatches(value,stored) {
  if (typeof value!=='string' || value.length>256 || !stored) return false;
  const [salt,hash]=stored.split(':');
  try { const supplied=crypto.scryptSync(value,salt,64); const expected=Buffer.from(hash,'hex'); return supplied.length===expected.length && crypto.timingSafeEqual(supplied,expected); } catch { return false; }
}
export const clean = (value,max=200) => typeof value==='string' ? value.trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').slice(0,max) : '';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL,password_hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,csrf TEXT NOT NULL,expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY,sha256 TEXT NOT NULL,storage_kind TEXT NOT NULL,storage_path TEXT NOT NULL,filename TEXT NOT NULL,size INTEGER NOT NULL,created_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS documents_sha ON documents(sha256);
  CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY,payload TEXT NOT NULL,document_id TEXT REFERENCES documents(id),origin TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS aliases (external_id TEXT PRIMARY KEY,record_id TEXT REFERENCES records(id));
  CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY,sha256 TEXT NOT NULL UNIQUE,document_id TEXT NOT NULL REFERENCES documents(id),filename TEXT NOT NULL,status TEXT NOT NULL,analysis TEXT,error TEXT,record_id TEXT REFERENCES records(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,kind TEXT NOT NULL,status TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT NOT NULL,entity_id TEXT,details TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT PRIMARY KEY,count INTEGER NOT NULL,until INTEGER NOT NULL);`;

// Mesmo formato do cliente libSQL (execute/batch/executeMultiple), sobre o SQLite embutido do Node: desenvolvimento e testes.
function localClient(file) {
  const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const execute=statement=>{
    const { sql,args=[] }=typeof statement==='string' ? { sql:statement } : statement,prepared=db.prepare(sql);
    if (prepared.columns().length) return { rows:prepared.all(...args),rowsAffected:0 };
    return { rows:[],rowsAffected:Number(prepared.run(...args).changes) };
  };
  return {
    async execute(statement) { return execute(statement); },
    async executeMultiple(sql) { db.exec(sql); },
    async batch(statements) { db.exec('BEGIN IMMEDIATE');try { const results=statements.map(execute);db.exec('COMMIT');return results; } catch(error) { db.exec('ROLLBACK');throw error; } },
    close() { if (db.isOpen) db.close(); }
  };
}

const LOGIN_LIMIT=10,LOGIN_WINDOW_MS=15*60000;

export class Store {
  static async open(config) { const store=new Store(config); try { await store.init(); } catch(error) { store.close(); throw error; } return store; }
  constructor(config) {
    this.config=config;
    if (!config.databaseURL) { fs.mkdirSync(config.dataDir,{ recursive:true }); fs.mkdirSync(path.join(config.dataDir,'uploads'),{ recursive:true }); }
    this.db=config.databaseURL ? createClient({ url:config.databaseURL,authToken:config.databaseToken || undefined }) : localClient(path.join(config.dataDir,'atlas.sqlite'));
    this.cities=JSON.parse(fs.readFileSync(config.citiesFile,'utf8'));
    this.cityCodes=new Map(this.cities.map(city=>[city.uf+':'+normalize(city.nome),city.codigo_ibge]));
    this.taxonomy=JSON.parse(fs.readFileSync(path.join(ROOT,'backend','taxonomy.json'),'utf8'));
  }
  async init() {
    await this.db.executeMultiple(SCHEMA);
    const account=await this.get('SELECT * FROM account WHERE id=1');
    if (!account) {
      if (this.config.adminPassword.length<10) throw new Error('Defina ATLAS_ADMIN_PASSWORD com pelo menos 10 caracteres antes de iniciar o sistema.');
      await this.run('INSERT OR IGNORE INTO account VALUES(1,?,?)',[clean(this.config.adminUsername,80),passwordHash(this.config.adminPassword)]);
    } else if (this.config.adminPassword && (!passwordMatches(this.config.adminPassword,account.password_hash) || clean(this.config.adminUsername,80)!==account.username)) {
      if (this.config.adminPassword.length<10) throw new Error('ATLAS_ADMIN_PASSWORD deve ter pelo menos 10 caracteres.');
      await this.batch([['UPDATE account SET username=?,password_hash=? WHERE id=1',[clean(this.config.adminUsername,80),passwordHash(this.config.adminPassword)]],['DELETE FROM sessions']]);
    }
    if (!await this.setting('seed_imported')) await this.importSeed();
    if (!await this.setting('monitored_cities')) await this.setSetting('monitored_cities',this.config.monitoredCities);
    if (!this.config.serverless) {
      // Processo único: o que estava em andamento foi interrompido pelo reinício.
      const now=new Date().toISOString();
      await this.batch([["UPDATE uploads SET status='pending',updated_at=? WHERE status='processing'",[now]],["UPDATE jobs SET status='interrupted',updated_at=? WHERE status='running'",[now]]]);
    }
  }
  async all(sql,args=[]) { return (await this.db.execute({ sql,args })).rows.map(row=>({ ...row })); }
  async get(sql,args=[]) { return (await this.all(sql,args))[0]; }
  run(sql,args=[]) { return this.db.execute({ sql,args }); }
  batch(statements) { return this.db.batch(statements.map(([sql,args=[]])=>({ sql,args })),'write'); }
  async setting(key) { const row=await this.get('SELECT value FROM settings WHERE key=?',[key]);return row ? JSON.parse(row.value) : null; }
  settingStatement(key,value) { return ['INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',[key,JSON.stringify(value)]]; }
  setSetting(key,value) { return this.run(...this.settingStatement(key,value)); }
  auditStatement(action,id,details={}) { return ['INSERT INTO audit(action,entity_id,details,created_at) VALUES(?,?,?,?)',[action,id,JSON.stringify(details),new Date().toISOString()]]; }
  async importSeed() {
    const rows=fs.existsSync(this.config.seedFile) ? JSON.parse(fs.readFileSync(this.config.seedFile,'utf8')) : [];
    const hashesFile=path.join(ROOT,'src','seed-documents.json');
    const known=fs.existsSync(hashesFile) ? JSON.parse(fs.readFileSync(hashesFile,'utf8')) : {};
    const now=new Date().toISOString(),statements=[],documents=new Set();
    for (const record of rows) {
      let documentId=null;
      if (record.pdf_local) {
        const relative=record.pdf_local.replaceAll('\\','/'),target=path.resolve(ROOT,relative);
        let info=known[record.pdf_local];
        if (!info && target.startsWith(ROOT+path.sep) && fs.existsSync(target) && fs.realpathSync(target).startsWith(ROOT+path.sep)) { const bytes=fs.readFileSync(target);info={ sha256:digest(bytes),size:bytes.length }; }
        if (info && target.startsWith(ROOT+path.sep)) {
          // Identificador determinístico: duas instâncias importando ao mesmo tempo não duplicam documentos.
          documentId='seed-'+digest(relative).slice(0,24);
          if (!documents.has(documentId)) { documents.add(documentId);statements.push(['INSERT OR IGNORE INTO documents VALUES(?,?,?,?,?,?,?)',[documentId,info.sha256,'seed',relative,path.posix.basename(relative),info.size,now]]); }
        }
      }
      const payload={ ...record,categorias:record.categorias || [record.categoria],catalogo:'licitacoes',identification:'curated',participation:record.participation || participation(record),source_checked_at:null };
      delete payload.pdf_local;
      statements.push(['INSERT OR IGNORE INTO records VALUES(?,?,?,?,?,?,1)',[record.id,JSON.stringify(payload),documentId,'seed',now,now]]);
      for (const url of record.urls_adicionais || []) {
        const match=url.match(/\/compras\/(\d{14})\/(\d{4})\/(\d+)/);
        if (match) statements.push(['INSERT OR IGNORE INTO aliases VALUES(?,?)',[`${match[1]}-1-${match[3].padStart(6,'0')}/${match[2]}`,record.id]]);
      }
    }
    statements.push(this.settingStatement('seed_imported',{ date:now,records:rows.length }),this.settingStatement('changed_at',now),this.auditStatement('seed_imported',null,{ count:rows.length }));
    await this.batch(statements);
  }
  async loginBlocked(ip) { const row=await this.get('SELECT count,until FROM login_attempts WHERE ip=?',[ip]);return Boolean(row && row.count>=LOGIN_LIMIT && row.until>Date.now()); }
  async loginFailed(ip) {
    const now=Date.now();
    await this.batch([['DELETE FROM login_attempts WHERE until<=?',[now]],['INSERT INTO login_attempts VALUES(?,1,?) ON CONFLICT(ip) DO UPDATE SET count=count+1',[ip,now+LOGIN_WINDOW_MS]]]);
  }
  loginSucceeded(ip) { return this.run('DELETE FROM login_attempts WHERE ip=?',[ip]); }
  async login(username,password) {
    const account=await this.get('SELECT * FROM account WHERE id=1');
    const valid=passwordMatches(password,account.password_hash);
    if (!valid || clean(username,80).toLowerCase()!==account.username.toLowerCase()) return null;
    const token=crypto.randomBytes(32).toString('base64url'),csrf=crypto.randomBytes(24).toString('base64url');const now=new Date();
    const expires=new Date(now.getTime()+this.config.sessionHours*3600000).toISOString();
    await this.batch([['DELETE FROM sessions WHERE expires_at < ?',[now.toISOString()]],['INSERT INTO sessions VALUES(?,?,?,?)',[digest(token),csrf,expires,now.toISOString()]]]);
    return { token,csrf,expires,user:{ username:account.username,name:this.config.adminName,shared:true } };
  }
  async session(token) {
    if (!token || token.length>200) return null;
    const row=await this.get('SELECT s.csrf,s.expires_at,a.username FROM sessions s JOIN account a ON a.id=1 WHERE s.token_hash=? AND s.expires_at>?',[digest(token),new Date().toISOString()]);
    return row ? { csrf:row.csrf,expires:row.expires_at,user:{ username:row.username,name:this.config.adminName,shared:true } } : null;
  }
  async logout(token) { if (token) await this.run('DELETE FROM sessions WHERE token_hash=?',[digest(token)]); }
  async listRecords() { return (await this.all("SELECT * FROM records WHERE json_extract(payload,'$.excluded_at') IS NULL ORDER BY updated_at DESC")).map(row=>this.hydrate(row)); }
  async excludeExternal(id,reason) {
    const row=await this.get('SELECT payload,origin FROM records WHERE id=?',[id]);if (!row || row.origin!=='source') return;
    const now=new Date().toISOString(),payload=JSON.parse(row.payload);
    await this.batch([['UPDATE records SET payload=?,updated_at=?,version=version+1 WHERE id=?',[JSON.stringify({ ...payload,excluded_at:now,exclusion_reason:reason }),now,id]],this.auditStatement('source_excluded',id,{ reason }),this.settingStatement('changed_at',now)]);
  }
  async record(id) { const row=await this.get('SELECT * FROM records WHERE id=?',[id]);return row ? this.hydrate(row) : null; }
  hydrate(row) { const payload=JSON.parse(row.payload);return { ...payload,codigo_ibge:payload.codigo_ibge || this.cityCodes.get(payload.uf+':'+normalize(payload.municipio)) || null,id:row.id,origin:row.origin,version:row.version,document_id:row.document_id,pdf_local:row.document_id ? `api/documents/${row.document_id}` : '',created_at:row.created_at,updated_at:row.updated_at }; }
  document(id) { return this.get('SELECT * FROM documents WHERE id=?',[id]); }
  documentPath(document) {
    const parent=document.storage_kind==='seed' ? ROOT : this.config.dataDir;const target=path.resolve(parent,document.storage_path);
    if (!target.startsWith(parent+path.sep)) throw new AppError(404,'Documento não encontrado.');return target;
  }
  async duplicate(sha) { const row=await this.get('SELECT r.* FROM records r JOIN documents d ON r.document_id=d.id WHERE d.sha256=? LIMIT 1',[sha]);return row ? this.hydrate(row) : null; }
  async uploadByHash(sha) { return this.hydrateUpload(await this.get('SELECT * FROM uploads WHERE sha256=?',[sha])); }
  hydrateUpload(row) { return row ? { ...row,analysis:row.analysis ? JSON.parse(row.analysis) : null,error:row.error || null } : null; }
  async upload(id) { return this.hydrateUpload(await this.get('SELECT * FROM uploads WHERE id=?',[id])); }
  async uploads() { return (await this.all('SELECT * FROM uploads ORDER BY created_at DESC LIMIT 150')).map(row=>this.hydrateUpload(row)); }
  async createUpload(id,sha,filename,size,storage) {
    const now=new Date().toISOString(),documentId=crypto.randomUUID();
    await this.batch([['INSERT INTO documents VALUES(?,?,?,?,?,?,?)',[documentId,sha,storage.kind,storage.path,filename,size,now]],['INSERT INTO uploads VALUES(?,?,?,?,?,?,?,?,?,?)',[id,sha,documentId,filename,'pending',null,null,null,now,now]]]);
    return this.upload(id);
  }
  async updateUpload(id,status,analysis=null,error=null) { await this.run('UPDATE uploads SET status=?,analysis=COALESCE(?,analysis),error=?,updated_at=? WHERE id=?',[status,analysis ? JSON.stringify(analysis) : null,error,new Date().toISOString(),id]);return this.upload(id); }
  async saveUpload(id,fields,automatic=false) {
    const upload=await this.upload(id);if (!upload) throw new AppError(404,'Envio não encontrado.');
    if (!upload.analysis && ['pending','processing'].includes(upload.status)) throw new AppError(409,'Aguarde a leitura do PDF antes de confirmar.');
    upload.analysis ||= { confidence:{ city:0,category:0 },excerpt:'' };
    const payload=validateRecord({ ...upload.analysis,...fields },this.cities);
    const now=new Date().toISOString(),recordId=upload.record_id || `upload:${id}`;
    Object.assign(payload,{ fonte:'Documento enviado pela equipe',catalogo:'licitacoes',analysis_confidence:upload.analysis.confidence,identification:automatic ? 'automatic' : 'reviewed',data_envio:upload.created_at,documento:upload.filename,source_checked_at:null,participation:participation({ ...payload,text:upload.analysis.excerpt }) });
    await this.batch([
      ['INSERT INTO records VALUES(?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,version=records.version+1',[recordId,JSON.stringify(payload),upload.document_id,'upload',upload.created_at,now]],
      ["UPDATE uploads SET status='included',record_id=?,updated_at=? WHERE id=?",[recordId,now,id]],
      this.settingStatement('changed_at',now),this.auditStatement(automatic ? 'upload_auto_included' : 'upload_reviewed',recordId,{ city:payload.municipio,categories:payload.categorias })
    ]);
    return this.record(recordId);
  }
  async editRecord(id,fields) {
    const current=await this.record(id);if (!current) throw new AppError(404,'Edital não encontrado.');
    const conflict=()=>new AppError(409,'Este registro foi alterado. Atualize os dados antes de salvar.','version_conflict');
    if (Number(fields.version)!==current.version) throw conflict();
    const changes=validateRecord({ ...current,...fields },this.cities),now=new Date().toISOString();
    const payload={ ...current,...changes,identification:'reviewed',participation:participation({ ...changes,participation:fields.participation || current.participation }),manual_status:clean(fields.manual_status || current.manual_status || '',40) };
    for (const key of ['id','document_id','pdf_local','version','origin','created_at','updated_at']) delete payload[key];
    // Controle otimista: só grava se ninguém alterou o registro desde a leitura.
    const [updated]=await this.batch([['UPDATE records SET payload=?,updated_at=?,version=version+1 WHERE id=? AND version=?',[JSON.stringify(payload),now,id,current.version]]]);
    if (!updated.rowsAffected) throw conflict();
    await this.batch([this.settingStatement('changed_at',now),this.auditStatement('record_edited',id,{ city:payload.municipio })]);
    return this.record(id);
  }
  async upsertExternal(payload) {
    if (await this.get('SELECT record_id FROM aliases WHERE external_id=?',[payload.id])) return { skipped:true };
    const current=await this.record(payload.id),now=new Date().toISOString();
    const incoming=Object.fromEntries(Object.entries(payload).filter(([key,value])=>value!==undefined && !((value==='' || value===null) && current?.[key])));
    const merged={ ...(current || {}),...incoming,categorias:payload.categorias || [payload.categoria] };
    // Correções manuais ficam preservadas; a situação, os prazos e os dados da fonte continuam sendo atualizados.
    if (current && (current.origin==='seed' || ['reviewed','curated'].includes(current.identification))) for (const key of ['municipio','uf','categoria','categorias','objeto','numero','processo','participation']) merged[key]=current[key];
    for (const key of ['pdf_local','document_id','version','created_at','updated_at','origin']) delete merged[key];
    await this.batch([['INSERT INTO records VALUES(?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,version=records.version+1',[payload.id,JSON.stringify(merged),current?.document_id || null,current?.origin || 'source',current?.created_at || now,now]],this.settingStatement('changed_at',now)]);
    return { added:!current,updated:Boolean(current) };
  }
  async createJob(kind) { const id=crypto.randomUUID(),now=new Date().toISOString();await this.run('INSERT INTO jobs VALUES(?,?,?,?,?,?)',[id,kind,'running','{}',now,now]);return id; }
  updateJob(id,status,details) { return this.run('UPDATE jobs SET status=?,details=?,updated_at=? WHERE id=?',[status,JSON.stringify(details),new Date().toISOString(),id]); }
  async lastJob() { const row=await this.get('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 1');return row ? { ...row,details:JSON.parse(row.details) } : null; }
  close() { this.db.close(); }
}

const normalize=value=>String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export function validateRecord(fields,cities) {
  const municipio=clean(fields.municipio,100),uf=clean(fields.uf,2).toUpperCase(),numero=clean(fields.numero,200),objeto=clean(fields.objeto,14000);
  const city=cities.find(c=>normalize(c.nome)===normalize(municipio) && c.uf===uf);
  if(!city)throw new AppError(422,'Escolha uma cidade e UF válidas.');
  if(numero.length<3 || objeto.length<20)throw new AppError(422,'Informe a identificação e o objeto do edital.');
  let categorias=Array.isArray(fields.categorias) ? fields.categorias.map(v=>clean(v,120)).filter(Boolean) : [clean(fields.categoria,120)].filter(Boolean);
  categorias=[...new Set(categorias)].slice(0,25);if(!categorias.length)throw new AppError(422,'Selecione ao menos um tipo de software.');
  const categoria=categorias.includes(fields.categoria) ? clean(fields.categoria,120) : categorias[0];
  const date=(value,time=false)=>{if(!value)return null;const text=clean(value,25),parsed=new Date(text.slice(0,10)+'T12:00:00Z');if(!new RegExp(time ? '^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2})?$' : '^\\d{4}-\\d{2}-\\d{2}$').test(text) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==text.slice(0,10) || (text.length>10 && (Number(text.slice(11,13))>23 || Number(text.slice(14,16))>59)))throw new AppError(422,'Informe datas válidas.');return text;};
  const url=clean(fields.url,2048);if(url && !/^https?:\/\//i.test(url))throw new AppError(422,'O link da fonte deve começar com http:// ou https://.');
  const kinds=['Edital','Contratação direta / aviso','Escopo a confirmar'];
  let join=null;if(fields.participation && typeof fields.participation==='object'){const link=clean(fields.participation.url,2048);if(link && !/^https?:\/\//i.test(link))throw new AppError(422,'Informe um link válido para participação.');join={mode:'propostas',platform:clean(fields.participation.platform,120),url:link || null,instructions:clean(fields.participation.instructions,4000)};}
  return {municipio:city.nome,uf,codigo_ibge:city.codigo_ibge,numero,objeto,orgao:clean(fields.orgao,300),processo:clean(fields.processo,100),tipo:kinds.includes(fields.tipo) ? fields.tipo : 'Edital',categoria,categorias,publicacao:date(fields.publicacao),prazo:date(fields.prazo,true),abertura_propostas:date(fields.abertura_propostas,true),url,valor_estimado:fields.valor_estimado==null || fields.valor_estimado==='' ? null : Number.isFinite(Number(fields.valor_estimado)) && Number(fields.valor_estimado)>=0 ? Number(fields.valor_estimado) : null,observacoes:clean(fields.observacoes,4000),desenvolvimento:clean(fields.desenvolvimento,200),manual_status:clean(fields.manual_status,40),...(join ? {participation:join} : {})};
}

export function participation(record) {
  if(record.participation?.url || record.participation?.instructions)return record.participation;
  const text=normalize([record.text,record.objeto,record.link_sistema_origem,record.linkSistemaOrigem,record.pdf_url,record.observacoes].filter(Boolean).join(' '));
  const platforms=[['bll','BLL Compras','https://bllcompras.org.br'],['portaldecompraspublicas','Portal de Compras Públicas','https://www.portaldecompraspublicas.com.br'],['compras.gov','Compras.gov.br','https://www.gov.br/compras'],['comprasnet','Compras.gov.br','https://www.gov.br/compras'],['licitanet','Licitanet','https://licitanet.com.br'],['bbmnet','BBMNET','https://novobbmnet.com.br']];
  const selected=platforms.find(([term])=>text.includes(term));
  return {mode:'propostas',platform:selected?.[1] || null,url:selected?.[2] || null,instructions:selected ? `Cadastre a empresa e credencie o representante na ${selected[1]}. Localize o órgão e o pregão indicado no edital, envie a proposta e os documentos exigidos dentro do prazo e acompanhe a sessão de lances. Consulte no edital os requisitos de habilitação, demonstração do software e contratação.` : 'Consulte o edital e o aviso mais recente para identificar a plataforma da disputa, os requisitos de cadastro e a forma de envio da proposta. O cadastro da empresa, sozinho, não substitui o envio da proposta.'};
}
