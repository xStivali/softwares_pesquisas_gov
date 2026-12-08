import { participation } from './store.mjs';
import { brazilDate } from './status.mjs';
const normalize=value=>String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function relevantProcurement(object) {
  const text=normalize(object);
  const directSoftware=/software|licen[cs](?:a|as|iamento).{0,50}(?:sistema|programa|office|windows)|desenvolvimento.{0,50}(?:sistema|aplicativ)|sistema.{0,65}(?:gestao|administrativ|integrado|informatiz)|aplicativ/.test(text);
  const unrelated=/tratamento de mofo|pintura|preparacao de superficies|(?:reforma|construcao).{0,50}(?:sala|departamento)|abastecimento.{0,40}frota|postos de combustiveis/.test(text);
  if(unrelated && !/(?:licenciamento|locacao|cessao|desenvolvimento|fornecimento).{0,60}software/.test(text))return false;
  if(directSoftware)return true;
  return /servicos.{0,40}(?:de|em) (?:informatica|tecnologia da informacao|ti\b)|(?:consultoria|suporte tecnico|outsourcing).{0,50}(?:informatica|tecnologia da informacao|ti\b)|infraestrutura de (?:ti|redes)|seguranca (?:da informacao|cibernetica)|informatizacao/.test(text);
}

export class Sources {
  constructor(store,notify) {this.store=store;this.config=store.config;this.notify=notify;this.active=null;this.closed=false;this.timer=null;this.pace=0;}
  async init() {if(this.config.serverless)return;this.config.autoSync=(await this.store.setting('auto_sync')) ?? this.config.autoSync;this.config.syncIntervalMinutes=(await this.store.setting('sync_interval_minutes')) || this.config.syncIntervalMinutes;}
  start() {if(this.config.autoSync && !this.config.serverless)this.timer=setTimeout(()=>{this.run();this.timer=setInterval(()=>this.run(),Math.max(30,this.config.syncIntervalMinutes)*60000);this.timer.unref?.();},15000);this.timer?.unref?.();}
  close(){this.closed=true;clearTimeout(this.timer);clearInterval(this.timer);}
  async state(){const serverless=this.config.serverless;return {job:await this.store.lastJob(),sources:(await this.store.setting('sources_state')) || {},auto_sync:serverless || this.config.autoSync,interval_minutes:serverless ? 1440 : this.config.syncIntervalMinutes,schedule_fixed:serverless,monitored_cities:(await this.store.setting('monitored_cities')) || this.config.monitoredCities};}
  async fetchText(url,json=true) {
    if(this.closed)throw new Error('Atualização interrompida.');
    const remaining=Math.max(0,this.pace-Date.now());if(remaining)await pause(remaining);this.pace=Date.now()+this.config.sourcePaceMs;
    for(let attempt=0;attempt<3;attempt++) {
      let response;
      try{response=await this.config.sourceFetch(url,{headers:{'User-Agent':'Atlas/1.0 (consulta de editais publicos)','Accept':json ? 'application/json' : 'text/html'},signal:AbortSignal.timeout(35000)});}catch(error){
        if(attempt<2 && !this.closed){await pause(this.config.sourceRetryDelayMs*(attempt+1));continue;}
        throw new Error('Falha de conexão com a fonte após as tentativas de consulta.');
      }
      if(response.status===429 && attempt<2) {const retry=Number(response.headers.get('retry-after'));await pause(Number.isFinite(retry) && retry>0 ? retry*1000 : 3000*(attempt+1));continue;}
      if(!response.ok)throw new Error(`Fonte respondeu ${response.status}.`);
      const text=await response.text();if(text.length>12*1024*1024)throw new Error('Resposta da fonte excedeu o limite.');return json ? JSON.parse(text) : text;
    }
    throw new Error('Fonte indisponível por limite de consultas.');
  }
  async configure(fields){if(this.config.serverless)return;if(typeof fields.auto_sync==='boolean'){this.config.autoSync=fields.auto_sync;await this.store.setSetting('auto_sync',fields.auto_sync);}if(Number.isFinite(Number(fields.interval_minutes))){this.config.syncIntervalMinutes=Math.max(30,Math.min(1440,Number(fields.interval_minutes)));await this.store.setSetting('sync_interval_minutes',this.config.syncIntervalMinutes);}clearTimeout(this.timer);clearInterval(this.timer);this.start();}
  // Uma atualização por vez. Na Vercel cada requisição é isolada: a trava é o último job "running" recente no banco.
  async run(){
    if(this.active)return {id:this.activeId,promise:this.active};
    if(this.config.serverless){const last=await this.store.lastJob();if(last?.status==='running' && Date.now()-new Date(last.updated_at).getTime()<6*60000)return {id:last.id,promise:Promise.resolve()};}
    const id=await this.store.createJob('sources');this.activeId=id;this.active=this.execute(id).finally(()=>{this.active=null;});return {id,promise:this.active};
  }
  async execute(id) {
    const details={added:0,checked:0,queries:0,errors:[],phase:'pncp'},states=(await this.store.setting('sources_state')) || {};
    const update=async()=>{await this.store.updateJob(id,'running',details);this.notify('sync',{id});};await update();
    const monitored=(await this.store.setting('monitored_cities')) || this.config.monitoredCities,cities=this.store.cities.filter(c=>monitored.includes(c.codigo_ibge));
    const mark=(name,success,error=null)=>{const previous=states[name] || {};states[name]={...previous,enabled:true,last_attempt_at:new Date().toISOString(),...(success ? {last_success_at:new Date().toISOString(),error:null} : {error}),status:success ? 'ok' : 'error'};};
    let pncpSuccess=0,pncpErrors=0;
    try {
      for(const record of (await this.store.listRecords()))if(record.origin==='source' && !['reviewed','curated'].includes(record.identification) && !this.relevant(record.objeto))await this.store.excludeExternal(record.id,'Objeto fora do escopo de fornecimento de software e serviços de tecnologia.');
      for(const city of cities)for(const query of this.config.syncQueries) {
        if(this.closed)throw new Error('Atualização interrompida.');
        try {
          for(let page=1;page<=3;page++) {
            const params=new URLSearchParams({q:query,tipos_documento:'edital',ordenacao:'-data',pagina:String(page),tam_pagina:'50',municipios:city.codigo_ibge});
            let data;try{data=await this.fetchText(`${this.config.pncpBaseURL}/api/search/?${params}`);}catch{params.delete('ordenacao');data=await this.fetchText(`${this.config.pncpBaseURL}/api/search/?${params}`);}
            pncpSuccess++;details.queries++;
            const items=Array.isArray(data.items) ? data.items : [];
            const since=brazilDate(new Date(Date.now()-180*86400000));
            for(const item of items) {
              if(item.codigo_ibge!==city.codigo_ibge || !item.numero_controle_pncp || !this.relevant(item.description))continue;
              const existing=await this.store.record(item.numero_controle_pncp);
              if(!existing && (item.data_publicacao_pncp || '').slice(0,10)<since && (item.data_fim_vigencia || '').slice(0,10)<brazilDate())continue;
              const record=this.pncpRecord(item,city);
              const saved=await this.store.upsertExternal(record);if(saved.skipped)continue;
              details.added+=saved.added ? 1 : 0;details.checked++;
            }
            await update();
            if(page*50>=(data.total || 0) || !items.length || items.every(i=>(i.data_publicacao_pncp || '').slice(0,10)<since))break;
          }
        } catch(error) {pncpErrors++;details.errors.push({source:'PNCP',city:city.nome,message:error.message});await update();}
      }
      // Prazos e documentos dos registros conhecidos/futuros são conferidos diretamente.
      const direct=(await this.store.listRecords()).filter(r=>/^\d{14}-1-\d+\/\d{4}$/.test(r.id) && (r.prazo || '').slice(0,10)>=brazilDate()).slice(0,25);
      for(const record of direct) {
        const match=record.id.match(/^(\d{14})-1-(\d+)\/(\d{4})$/);
        try {
          const item=await this.fetchText(`${this.config.pncpBaseURL}/api/consulta/v1/orgaos/${match[1]}/compras/${match[3]}/${Number(match[2])}`);
          let files=[];try{files=await this.fetchText(`${this.config.pncpBaseURL}/api/pncp/v1/orgaos/${match[1]}/compras/${match[3]}/${Number(match[2])}/arquivos`);}catch{}
          const file=(Array.isArray(files) ? files : []).filter(f=>f.statusAtivo!==false && (f.tipoDocumentoId===2 || /edital/i.test(f.titulo || '')) && !/ata|homolog|adjudic|despach|decis|comunic/i.test(f.titulo || '')).at(-1);
          await this.store.upsertExternal({...record,source_status:item.situacaoCompraNome,source_has_result:item.existeResultado===true,source_checked_at:new Date().toISOString(),source_deadline_verified:Boolean(item.dataEncerramentoProposta),prazo:item.dataEncerramentoProposta?.slice(0,16) || record.prazo,abertura_propostas:item.dataAberturaProposta?.slice(0,16) || record.abertura_propostas,pdf_url:file?.url || record.pdf_url,documento:file?.titulo || record.documento,participation:participation({...record,linkSistemaOrigem:item.linkSistemaOrigem})});
          pncpSuccess++;details.checked++;
        }catch(error){details.errors.push({source:'PNCP',id:record.id,message:error.message});pncpErrors++;}
      }
      mark('pncp',pncpSuccess>0,pncpSuccess ? null : 'Não foi possível consultar o PNCP.');if(pncpErrors && pncpSuccess)states.pncp.status='partial';
      details.phase='municipais';await update();let municipalSuccess=0,municipalErrors=0;
      for(const record of (await this.store.listRecords()).filter(r=>r.id.startsWith('MUNICIPAL-'))) {
        if(this.closed)break;
        try {
          const raw=await this.fetchText(record.url,false);
          if(/CONTINUAR PARA LICITA|g-recaptcha|cf-chl/i.test(raw))throw new Error('O portal requer acesso interativo; consulte a página oficial.');
          const text=raw.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n))).replace(/\s+/g,' ');
          const status=text.match(/PROCESSO\s+STATUS\s+VALOR ESTIMADO\s+.{1,60}?\b(ATIVO|ENCERRADO|SUSPENSO|REVOGADO|ANULADO)\b/i)?.[1];
          if(!status)throw new Error('O portal não informou situação em formato reconhecível.');
          await this.store.upsertExternal({...record,source_status:status==='ENCERRADO' ? 'encerrado' : status,source_checked_at:new Date().toISOString(),source_deadline_verified:false});municipalSuccess++;details.checked++;
        }catch(error){municipalErrors++;details.errors.push({source:'Portal municipal',city:record.municipio,message:error.message});}
      }
      mark('municipais',municipalSuccess>0,municipalSuccess ? null : 'Alguns portais exigem consulta manual.');
      if(municipalErrors && municipalSuccess)states.municipais.status='partial';
      states.pci={enabled:false,status:'out_of_scope',note:'O MCP do PCI oferece concursos de carreira; não disponibiliza busca de licitações de software.'};
      await this.store.setSetting('sources_state',states);details.phase='finished';
      await this.store.updateJob(id,details.errors.length ? (pncpSuccess || municipalSuccess ? 'partial' : 'failed') : 'completed',details);
      this.notify('acervo',{job:id});this.notify('sync',{id});
    }catch(error){details.errors.push({source:'Atualização',message:error.message});if(!this.closed)await this.store.updateJob(id,'failed',details).catch(()=>{});}
  }
  relevant(text){return relevantProcurement(text);}
  classify(text){const normalized=normalize(text),scored=this.store.taxonomy.map(rule=>({name:rule.name,score:rule.strong.filter(p=>new RegExp(p).test(normalized)).length*4+rule.patterns.filter(p=>new RegExp(p).test(normalized)).length})).filter(r=>r.score).sort((a,b)=>b.score-a.score);return scored[0]?.name || 'Software — escopo a detalhar';}
  pncpRecord(item,city) {
    const categoria=this.classify(item.description),text=normalize(item.description);
    const categorias=[categoria,...this.store.taxonomy.filter(rule=>rule.name!==categoria && rule.strong.some(pattern=>new RegExp(pattern).test(text))).map(rule=>rule.name)];
    const url=`https://pncp.gov.br/app${item.item_url}`;
    const prazo=(item.data_fim_recebimento_propostas || item.data_fim_vigencia || '').slice(0,16) || null;
    return {id:item.numero_controle_pncp,tipo:String(item.tipo_id)==='1' ? 'Edital' : 'Contratação direta / aviso',catalogo:'licitacoes',municipio:city.nome,uf:city.uf,codigo_ibge:city.codigo_ibge,orgao:String(item.orgao_nome || '').slice(0,300),numero:String(item.title || 'Edital PNCP').slice(0,200),numero_pncp:item.title,processo:'',objeto:String(item.description || '').slice(0,14000),categoria,categorias,publicacao:item.data_publicacao_pncp?.slice(0,10) || null,origem_data:'Publicação PNCP',prazo,source_deadline_verified:Boolean(prazo),abertura_propostas:(item.data_inicio_recebimento_propostas || item.data_inicio_vigencia || '').slice(0,16) || null,valor_estimado:item.valor_total_estimado || null,valor_homologado:item.valor_total_homologado || null,url,pdf_url:'',source_status:item.cancelado ? 'cancelado' : item.situacao_nome,source_has_result:item.tem_resultado===true,source_checked_at:new Date().toISOString(),fonte:'PNCP',participation:participation({...item,objeto:item.description})};
  }
}
