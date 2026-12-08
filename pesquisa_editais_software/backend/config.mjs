import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// A integração Turso da Vercel cria as variáveis com um prefixo escolhido na instalação (ex.: TURSO_DATABASE_URL,
// STORAGE_URL). Os nomes documentados têm prioridade; senão, usa a variável *_URL que aponta para um banco libSQL.
// Com o prefixo TURSO_DATABASE, a integração cria TURSO_DATABASE_URL e TURSO_DATABASE_TURSO_AUTH_TOKEN.
function tursoDatabase(env) {
  const key=['TURSO_DATABASE_URL','ATLAS_DATABASE_URL'].find(name=>env[name]) || Object.keys(env).sort().find(name=>name.endsWith('_URL') && /^libsql:\/\//.test(env[name] || ''));
  if (!key) return { url:'',token:'' };
  const prefix=key.slice(0,-'_URL'.length);
  const token=[prefix+'_AUTH_TOKEN',prefix+'_TURSO_AUTH_TOKEN',prefix+'_TOKEN','TURSO_AUTH_TOKEN','ATLAS_DATABASE_TOKEN'].map(name=>env[name]).find(Boolean);
  return { url:env[key],token:token || '' };
}

export function configuration(overrides={}) {
  const env=process.env,serverless=overrides.serverless ?? Boolean(env.VERCEL),database=tursoDatabase(env);
  const config = {
    serverless,
    dataDir: path.resolve(env.ATLAS_DATA_DIR || (serverless ? '/tmp/atlas' : path.join(ROOT,'data'))),
    // Turso (libSQL) na Vercel; arquivo SQLite local no desenvolvimento e nos testes.
    databaseURL: database.url,
    databaseToken: database.token,
    // Vercel Blob guarda os PDFs enviados quando o token existe; sem ele, ficam em dataDir/uploads.
    blobToken: env.BLOB_READ_WRITE_TOKEN || '',
    cronSecret: env.CRON_SECRET || '',
    background: promise=>{promise.catch(error=>console.error('Atlas:',error.message));},
    seedFile: path.join(ROOT,'src','listagem_consolidada.json'),
    citiesFile: path.join(ROOT,'src','municipios-br.json'),
    python: process.env.ATLAS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    adminUsername: process.env.ATLAS_ADMIN_USER || 'admin',
    adminPassword: process.env.ATLAS_ADMIN_PASSWORD || '',
    adminName: process.env.ATLAS_ADMIN_NAME || 'Equipe',
    cookieSecure: serverless || process.env.ATLAS_COOKIE_SECURE === 'true',
    publicURL: process.env.ATLAS_PUBLIC_URL || '',
    trustProxy: serverless || process.env.ATLAS_TRUST_PROXY === 'true',
    sessionHours: 12,
    maxUploadBytes: 50*1024*1024,
    analysisTimeoutMs: 180000,
    analysisConcurrency: 2,
    autoSync: !serverless && process.env.ATLAS_AUTO_SYNC !== 'false',
    syncIntervalMinutes: Number(process.env.ATLAS_SYNC_INTERVAL_MINUTES || 360),
    pncpBaseURL: process.env.ATLAS_PNCP_URL || 'https://pncp.gov.br',
    syncQueries: ['software','informatizado','tecnologia da informação'],
    monitoredCities: ['3549102','3500303','3556404','3530508','3508702','3500402','3102605','3151800','3548104'],
    sourceFetch: globalThis.fetch,
    sourcePaceMs: 450,
    sourceRetryDelayMs: 1000,
    port: Number(process.env.ATLAS_PORT || process.env.ATLAS_PREVIEW_PORT || 8877),
    host: process.env.ATLAS_HOST || '127.0.0.1',
    ...overrides
  };
  config.dataDir = path.resolve(config.dataDir);
  if (config.serverless && !config.databaseURL) throw new Error('Configure TURSO_DATABASE_URL e TURSO_AUTH_TOKEN: na Vercel o disco é temporário e o acervo seria perdido.');
  if (config.serverless && !config.blobToken) throw new Error('Conecte um Vercel Blob ao projeto (BLOB_READ_WRITE_TOKEN): na Vercel o disco é temporário e os PDFs seriam perdidos.');
  // Chave interna entre a API (Node) e o leitor de PDF (Python), derivada da senha compartilhada.
  config.analyzerKey = crypto.createHash('sha256').update('atlas-analyzer:'+config.adminPassword).digest('hex');
  return config;
}

export class AppError extends Error {
  constructor(status,message,code='request_error') { super(message); this.status=status; this.code=code; }
}
