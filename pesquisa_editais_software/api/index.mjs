// Função única da Vercel para /api/* e /health (ver rewrites em vercel.json).
import { waitUntil } from '@vercel/functions';
import { createApp } from '../server.mjs';

let app=null;
function getApp() {
  // A instância é reaproveitada entre requisições; se a inicialização falhar, a próxima requisição tenta de novo.
  app ||= createApp({serverless:true,background:promise=>waitUntil(promise.catch(error=>console.error('Atlas:',error.message)))}).catch(error=>{app=null;throw error;});
  return app;
}

export default async function handler(request,response) {
  let instance;
  try { instance=await getApp(); } catch(error) {
    console.error('Atlas:',error.message);
    response.statusCode=503;response.setHeader('Content-Type','application/json; charset=utf-8');
    return response.end(JSON.stringify({error:'O Atlas não está configurado: '+error.message,code:'not_configured'}));
  }
  return instance.handler(request,response);
}
