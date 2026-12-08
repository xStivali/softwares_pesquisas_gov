import test,{ mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { makeServer,root } from '../server.mjs';
import { statusOf } from '../backend/status.mjs';
import { participation } from '../backend/store.mjs';
import { configuration } from '../backend/config.mjs';
import { relevantProcurement } from '../backend/sources.mjs';
import { identifiedPDF,ambiguousPDF } from './fixtures.mjs';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function poll(callback,timeout=90000){const start=Date.now();while(Date.now()-start<timeout){const value=await callback();if(value)return value;await pause(120);}throw new Error('Leitura do PDF não terminou.');}

test('escopo exige software ou serviço de TI, mesmo quando o órgão menciona tecnologia',()=>{
  assert.equal(relevantProcurement('Locação de software integrado de gestão pública.'),true);
  assert.equal(relevantProcurement('Serviços especializados de tecnologia da informação e suporte técnico.'),true);
  assert.equal(relevantProcurement('Desenvolvimento de aplicativo para atendimento municipal.'),true);
  assert.equal(relevantProcurement('Pintura do banheiro e da sala de Tecnologia da Informação.'),false);
  assert.equal(relevantProcurement('Manutenção e adequação Departamento de Tecnologia da Informação e Inovação.'),false);
  assert.equal(relevantProcurement('Gerenciamento do abastecimento da frota municipal por sistema informatizado, com rede credenciada de postos de combustíveis.'),false);
  assert.equal(relevantProcurement('Locação de software para controle de abastecimento da frota.'),true);
});

test('status usa horário de Brasília, suspensão e incerteza de prazo',()=>{
  const now=new Date('2026-11-30T15:00:00Z');
  assert.equal(statusOf({prazo:'2026-11-30T08:00'},now).accepts_proposals,false);
  assert.equal(statusOf({prazo:'2026-12-03T08:00',source_checked_at:'2026-11-30T12:00:00Z'},now).code,'aberto');
  assert.equal(statusOf({prazo:'2026-12-03T08:00',source_status:'Suspensa'},now).code,'suspenso');
  assert.equal(statusOf({prazo:'2026-12-03T08:00',source_status:'encerrado'},now).accepts_proposals,false);
  assert.equal(statusOf({prazo:'2026-12-03T08:00',source_checked_at:'2026-11-30T12:00:00Z',source_deadline_verified:false},now).code,'aberto_previsto');
  assert.equal(statusOf({prazo:'2026-12-03T08:00',manual_status:'encerrado'},now).accepts_proposals,false);
  assert.equal(statusOf({prazo:'2026-11-30'},now).accepts_proposals,null);
  assert.equal(statusOf({},now).code,'a_confirmar');
});

test('registros PNCP podem ser consultados e revisados pelo identificador completo',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'records-'));
  const server=await makeServer({dataDir,adminUsername:'equipe-records',adminPassword:'senha-records-2026!',autoSync:false});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,id='54682836000142-1-000054/2026',endpoint=`/api/records/${encodeURIComponent(id)}`;
  try {
    assert.equal((await fetch(base+endpoint)).status,401);
    const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'equipe-records',password:'senha-records-2026!'})});
    assert.equal(login.status,200);
    const session=await login.json(),headers={Cookie:login.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':session.csrf,'Content-Type':'application/json'};
    const response=await fetch(base+endpoint,{headers});assert.equal(response.status,200);
    const {record}=await response.json();assert.equal(record.id,id);
    const revised={...record,numero:'Pregão 050/2026 revisado',prazo:'2099-12-04',valor_estimado:0};
    const edited=await fetch(base+endpoint,{method:'PUT',headers,body:JSON.stringify(revised)});assert.equal(edited.status,200);
    const saved=(await edited.json()).record;assert.equal(saved.id,id);assert.equal(saved.numero,revised.numero);assert.equal(saved.prazo,revised.prazo);assert.equal(saved.valor_estimado,0);assert.equal(saved.document_id,record.document_id);
    assert.equal((await fetch(base+endpoint,{method:'PUT',headers,body:JSON.stringify(revised)})).status,409);
    assert.equal((await fetch(base+'/api/records/'+id,{headers})).status,404);
    assert.equal((await fetch(base+'/api/records/'+encodeURIComponent(encodeURIComponent(id)),{headers})).status,404);
    assert.equal((await fetch(base+'/api/records/%ZZ',{headers})).status,400);
  } finally {
    await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});
  }
});

test('banco Turso é encontrado com qualquer prefixo criado pela integração da Vercel',()=>{
  const saved={...process.env};
  try {
    for(const key of Object.keys(process.env))if(/^(TURSO_|ATLAS_DATABASE_|STORAGE_|BANCO_)/.test(key))delete process.env[key];
    process.env.BANCO_URL='libsql://atlas-stivas.aws-us-east-1.turso.io';process.env.BANCO_AUTH_TOKEN='token-integracao';
    let config=configuration({serverless:false});
    assert.equal(config.databaseURL,'libsql://atlas-stivas.aws-us-east-1.turso.io');assert.equal(config.databaseToken,'token-integracao');
    // Nomes exatos criados pela integração Turso da Vercel com o prefixo TURSO_DATABASE.
    process.env.TURSO_DATABASE_URL='libsql://database-bistre-notebook.turso.io';process.env.TURSO_DATABASE_TURSO_AUTH_TOKEN='token-vercel';
    config=configuration({serverless:false});
    assert.equal(config.databaseURL,'libsql://database-bistre-notebook.turso.io');assert.equal(config.databaseToken,'token-vercel');
    delete process.env.TURSO_DATABASE_TURSO_AUTH_TOKEN;
    process.env.TURSO_DATABASE_URL='libsql://outro.turso.io';process.env.TURSO_AUTH_TOKEN='token-manual';
    config=configuration({serverless:false});
    assert.equal(config.databaseURL,'libsql://outro.turso.io','o nome documentado tem prioridade');assert.equal(config.databaseToken,'token-manual');
  } finally {
    for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);
  }
});

test('plataforma de participação vem dos dados do registro, não de identificador fixo no código',async()=>{
  const seed=JSON.parse(await fs.readFile(path.join(root,'src','listagem_consolidada.json'),'utf8'));
  assert.equal(seed.find(r=>r.id==='54682836000142-1-000054/2026').participation?.platform,'BLL Compras');
  assert.equal(participation({id:'54682836000142-1-000054/2026',objeto:'Locação de software legislativo.'}).platform,null);
});

test('limite de login atrás de proxy confiável é por cliente, sem bloquear a equipe inteira',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'proxy-'));
  const credentials={username:'equipe-proxy',password:'senha-proxy-2026!'};
  const server=await makeServer({dataDir,adminUsername:credentials.username,adminPassword:credentials.password,autoSync:false,trustProxy:true});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const attempt=(client,password)=>fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':client},body:JSON.stringify({...credentials,password})});
  try {
    for(let i=0;i<10;i++)assert.equal((await attempt('203.0.113.10','incorreta')).status,401);
    assert.equal((await attempt('203.0.113.10',credentials.password)).status,429);
    assert.equal((await attempt('203.0.113.20',credentials.password)).status,200);
    assert.equal((await attempt('198.51.100.1, 203.0.113.10',credentials.password)).status,429,'o IP anexado pelo proxy (último) identifica o cliente');
  } finally {
    await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});
  }
});

test('sem proxy confiável, X-Forwarded-For não contorna o limite de login',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'noproxy-'));
  const credentials={username:'equipe-direta',password:'senha-direta-2026!'};
  const server=await makeServer({dataDir,adminUsername:credentials.username,adminPassword:credentials.password,autoSync:false});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const attempt=(client,password)=>fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':client},body:JSON.stringify({...credentials,password})});
  try {
    for(let i=0;i<10;i++)assert.equal((await attempt('203.0.113.'+i,'incorreta')).status,401);
    assert.equal((await attempt('203.0.113.99',credentials.password)).status,429);
  } finally {
    await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});
  }
});

test('sincronização confere prazo que vence hoje no horário de Brasília, mesmo após 21h',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'tz-'));
  const id='88888888000188-1-000003/2026',checked=[];
  const sourceFetch=async url=>{if(url.includes('/api/search/'))return Response.json({items:[],total:0});if(url.endsWith('/arquivos'))return Response.json([]);checked.push(url);return Response.json({situacaoCompraNome:'Divulgada no PNCP',dataEncerramentoProposta:'2026-12-08T23:00:00',existeResultado:false});};
  mock.timers.enable({apis:['Date'],now:new Date('2026-12-09T01:30:00Z')}); // 08/12/2026 22h30 em Brasília
  const server=await makeServer({dataDir,adminUsername:'teste-tz',adminPassword:'senha-fixture-2026!',autoSync:false,monitoredCities:['3549102'],syncQueries:['software'],sourceFetch,sourcePaceMs:0,sourceRetryDelayMs:0,pncpBaseURL:'https://fixture.test'});
  try {
    await server.atlas.store.upsertExternal({id,tipo:'Edital',catalogo:'licitacoes',municipio:'São João da Boa Vista',uf:'SP',codigo_ibge:'3549102',numero:'Edital 3/2026',objeto:'Contratação de software integrado de gestão pública com implantação.',categoria:'Software — escopo a detalhar',categorias:['Software — escopo a detalhar'],prazo:'2026-12-08T23:00',fonte:'PNCP'});
    await (await server.atlas.sources.run()).promise;
    assert.ok(checked.some(url=>url.includes('/orgaos/88888888000188/compras/2026/3')),'o registro com prazo hoje às 23h deve ser conferido');
  } finally {
    mock.timers.reset();await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});
  }
});

test('agendamento diário só executa com o CRON_SECRET enviado pela Vercel',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'cron-'));let searches=0;
  const sourceFetch=async url=>{if(url.includes('/api/search/')){searches++;return Response.json({items:[],total:0});}return Response.json([]);};
  const server=await makeServer({dataDir,adminUsername:'teste-cron',adminPassword:'senha-fixture-2026!',autoSync:false,cronSecret:'segredo-do-cron-123',monitoredCities:['3549102'],syncQueries:['software'],sourceFetch,sourcePaceMs:0,sourceRetryDelayMs:0,pncpBaseURL:'https://fixture.test'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(base+'/api/cron/sync')).status,401);
    assert.equal((await fetch(base+'/api/cron/sync',{headers:{Authorization:'Bearer errado'}})).status,401);
    assert.equal(searches,0);
    const ok=await fetch(base+'/api/cron/sync',{headers:{Authorization:'Bearer segredo-do-cron-123'}});assert.equal(ok.status,200);
    assert.ok(searches>0);assert.equal((await server.atlas.store.lastJob()).status,'partial');
  } finally {
    await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});
  }
});

test('login compartilhado, upload automático, revisão, duplicidade e persistência',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'api-'));
  const config={dataDir,adminUsername:'equipe-test',adminPassword:'Senha-de-teste-2026!',autoSync:false,maxUploadBytes:1024*1024};
  let server=await makeServer(config);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let base=`http://127.0.0.1:${server.address().port}`;
  let cookie='',csrf='';
  async function call(route,options={}){const headers={...(cookie ? {Cookie:cookie} : {}),...(csrf ? {'X-CSRF-Token':csrf} : {}),...options.headers};let body=options.body;if(body && !(body instanceof FormData)){headers['Content-Type']='application/json';body=JSON.stringify(body);}const response=await fetch(base+route,{...options,headers,body,redirect:'manual'});let json;try{json=await response.clone().json();}catch{}return {response,json};}
  async function login(){const result=await call('/api/auth/login',{method:'POST',body:{username:'equipe-test',password:'Senha-de-teste-2026!'}});assert.equal(result.response.status,200);cookie=result.response.headers.get('set-cookie').split(';')[0];csrf=result.json.csrf;}
  async function upload(bytes,name){const form=new FormData();form.append('file',new Blob([bytes],{type:'application/pdf'}),name);return call('/api/uploads',{method:'POST',body:form});}
  try {
    assert.equal((await call('/')).response.status,302);
    assert.equal((await call('/api/records')).response.status,401);
    assert.equal((await call('/api/auth/login',{method:'POST',body:{username:'equipe-test',password:'incorreta'}})).response.status,401);
    await login();let result=await call('/api/records');assert.equal(result.json.records.length,94);
    assert.equal((await call('/src/listagem_consolidada.json')).response.status,404);
    const sourceRecord=result.json.records.find(r=>r.id==='54682836000142-1-000054/2026');
    assert.ok(sourceRecord.participation.instructions.includes('Cadastre'));
    assert.equal(sourceRecord.participation.platform,'BLL Compras');
    assert.equal((await call('/api/settings',{method:'PUT',headers:{'X-CSRF-Token':''},body:{auto_sync:false}})).response.status,403);
    assert.equal((await call('/api/settings',{method:'PUT',headers:{Origin:'https://outro-site.test'},body:{auto_sync:false}})).response.status,403);
    const doc=await call('/'+sourceRecord.pdf_local,{headers:{Range:'bytes=0-7'}});assert.equal(doc.response.status,206);assert.ok((await doc.response.text()).startsWith('%PDF-'));
    assert.equal((await upload(Buffer.from('arquivo que nao e PDF'),'falso.pdf')).response.status,415);
    assert.equal((await upload(Buffer.concat([Buffer.from('%PDF-'),Buffer.alloc(config.maxUploadBytes+1)]),'grande.pdf')).response.status,413);
    const [first,second]=await Promise.all([upload(identifiedPDF(),'../edital-auto.pdf'),upload(identifiedPDF(),'edital-duplicado.pdf')]);
    const id=first.json.upload?.id || second.json.upload?.id;assert.ok(id);
    const completed=await poll(async()=>{const {json}=await call('/api/uploads/'+id);return ['included','failed','review'].includes(json.upload.status) ? json.upload : null;});
    assert.equal(completed.status,'included',JSON.stringify(completed));assert.equal(completed.analysis.municipio,'Miguelópolis');assert.ok(completed.analysis.categorias.length>=2);
    result=await call('/api/records');assert.equal(result.json.records.length,95);const automatic=result.json.records.find(r=>r.id===completed.record_id);assert.equal(automatic.identification,'automatic');assert.ok(automatic.status.accepts_proposals);
    const duplicate=await upload(identifiedPDF(),'edital-auto.pdf');assert.equal(duplicate.json.duplicate,true);
    const unknown=await upload(ambiguousPDF(),'edital-revisar.pdf');const unknownId=unknown.json.upload.id;
    const review=await poll(async()=>{const {json}=await call('/api/uploads/'+unknownId);return ['included','failed','review'].includes(json.upload.status) ? json.upload : null;});assert.equal(review.status,'review');assert.equal((await call('/api/records')).json.records.length,95);
    const fields={...review.analysis,municipio:'Aguaí',uf:'SP',numero:'Pregão 1/2026 revisado',objeto:'Contratação de software de gestão de saúde com implantação e suporte.',categoria:'Saúde pública / SAMU',categorias:['Saúde pública / SAMU'],manual_status:'suspenso',participation:{mode:'propostas',platform:'BLL Compras',url:'https://bllcompras.org.br',instructions:'Cadastre a empresa na BLL e envie sua proposta.'}};
    const confirmed=await call(`/api/uploads/${unknownId}/confirm`,{method:'POST',body:fields});assert.equal(confirmed.response.status,200);assert.equal(confirmed.json.record.status.code,'suspenso');assert.equal(confirmed.json.record.participation.platform,'BLL Compras');
    assert.equal((await call('/api/records')).json.records.length,96);
    const edited=await call('/api/records/'+encodeURIComponent(confirmed.json.record.id),{method:'PUT',body:{...confirmed.json.record,version:confirmed.json.record.version,manual_status:'encerrado'}});assert.equal(edited.response.status,200);assert.equal(edited.json.record.status.code,'encerrado');
    const conflict=await call('/api/records/'+encodeURIComponent(confirmed.json.record.id),{method:'PUT',body:{...confirmed.json.record,manual_status:'aberto'}});assert.equal(conflict.response.status,409);
    const csv=await call('/api/export.csv');assert.ok((await csv.response.text()).includes('Miguelópolis'));
    await server.atlas.shutdown();server=await makeServer(config);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;
    assert.equal((await call('/api/records')).json.records.length,96);
    assert.equal((await call('/'+automatic.pdf_local)).response.status,200);
    const account=await server.atlas.store.get('SELECT password_hash FROM account');assert.ok(!account.password_hash.includes('Senha-de-teste'));
    await call('/api/auth/logout',{method:'POST',body:{}});assert.equal((await call('/api/records')).response.status,401);
  }finally{await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});}
});

test('sincronização oficial atualiza prazos, não duplica e preserva o acervo em falhas',async()=>{
  const tempRoot=path.join(root,'.test-data');await fs.mkdir(tempRoot,{recursive:true});const dataDir=await fs.mkdtemp(path.join(tempRoot,'sync-'));let suspended=false,offline=false;
  const id='99999999000199-1-000007/2026';
  const item={numero_controle_pncp:id,codigo_ibge:'3549102',description:'Contratação de software integrado de gestão pública com implantação e suporte.',title:'Edital 7/2026',tipo_id:'1',uf:'SP',municipio_nome:'São João da Boa Vista',orgao_nome:'Prefeitura de teste',item_url:'/compras/99999999000199/2026/7',data_publicacao_pncp:'2026-11-30T12:00:00',data_fim_vigencia:'2099-12-03T08:00',situacao_nome:'Divulgada no PNCP',tem_resultado:false};
  const sourceFetch=async url=>{if(offline)throw new Error('rede indisponível');if(url.includes('/api/search/'))return Response.json({items:[{...item,situacao_nome:suspended ? 'Suspensa' : item.situacao_nome}],total:1});if(url.endsWith('/arquivos'))return Response.json([]);return Response.json({situacaoCompraNome:suspended ? 'Suspensa' : 'Divulgada no PNCP',dataEncerramentoProposta:'2099-12-03T08:00:00',existeResultado:false});};
  const server=await makeServer({dataDir,adminUsername:'teste',adminPassword:'senha-fixture-2026!',autoSync:false,monitoredCities:['3549102'],syncQueries:['software'],sourceFetch,sourcePaceMs:0,sourceRetryDelayMs:0,pncpBaseURL:'https://fixture.test'});
  try {
    await (await server.atlas.sources.run()).promise;assert.equal((await server.atlas.store.listRecords()).length,95);assert.equal(statusOf(await server.atlas.store.record(id)).code,'aberto');
    await server.atlas.store.upsertExternal({...(await server.atlas.store.record(id)),prazo:null,source_deadline_verified:false});
    assert.equal((await server.atlas.store.record(id)).prazo,'2099-12-03T08:00');assert.equal(statusOf(await server.atlas.store.record(id)).code,'aberto_previsto');
    suspended=true;await (await server.atlas.sources.run()).promise;assert.equal((await server.atlas.store.listRecords()).length,95);assert.equal(statusOf(await server.atlas.store.record(id)).code,'suspenso');
    assert.equal((await server.atlas.store.record('54682836000142-1-000054/2026')).numero,'Pregão Eletrônico 002/2026 — retificação 001');
    offline=true;await (await server.atlas.sources.run()).promise;assert.equal((await server.atlas.store.listRecords()).length,95);assert.equal((await server.atlas.store.lastJob()).status,'failed');
  }finally{await server.atlas.shutdown();const resolved=path.resolve(dataDir);assert.ok(resolved.startsWith(path.resolve(tempRoot)+path.sep));await fs.rm(resolved,{recursive:true,force:true});}
});
