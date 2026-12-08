(() => {
  'use strict';
  const $=id=>document.getElementById(id),api=window.AtlasAPI;
  const escape=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const normalize=value=>String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const datetime=value=>value ? new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}) : 'Ainda não consultada';
  const safeURL=value=>/^https?:\/\//i.test(value || '') ? value : '';
  let uploadPoll=null,sourcePoll=null,knownIncluded=null,settingsPromise=null,draft=null,toastTimer=null,uploading=false,uploadRefreshing=null,sourceRefreshing=null;
  $('review-warnings').insertAdjacentHTML('beforebegin','<section class="participation-review"><h3>Como participar</h3><div class="review-grid"><label>Plataforma (opcional)<input name="participation_platform" maxlength="120" placeholder="Ex.: BLL Compras"></label><label>Link para participar<input name="participation_url" type="url" maxlength="2048" placeholder="https://…"></label></div><label class="wide-label">Instruções de participação<textarea name="participation_instructions" maxlength="4000" rows="3" placeholder="Cadastro, envio da proposta e documentos exigidos"></textarea></label></section>');
  $('sync-settings').elements.interval_minutes.add(new Option('A cada 30 minutos','30'),0);
  document.querySelector('.sync-run').insertAdjacentHTML('afterend','<a class="button button-outline" href="/api/export.csv" download>Exportar acervo atualizado ↗</a>');
  function settings(){return settingsPromise ||= api.request('/api/settings');}
  let blobUploader=null;
  function loadBlobUploader(){return blobUploader ||= new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='assets/blob-upload.js';script.onload=()=>resolve(window.AtlasBlobUpload);script.onerror=()=>{blobUploader=null;reject(new Error('Não foi possível preparar o envio do PDF.'));};document.head.append(script);});}
  async function uploadFile(file,config){
    if(!config.direct_upload){const form=new FormData();form.append('file',file,file.name);return api.request('/api/uploads',{method:'POST',body:form});}
    const [send,session]=await Promise.all([loadBlobUploader(),api.initialize()]);
    let url;try{url=await send(file,session.csrf);}catch{throw new Error(`${file.name}: o envio do PDF não foi concluído. Tente novamente.`);}
    return api.request('/api/uploads/register',{method:'POST',body:{url,filename:file.name}});
  }
  function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,5500);}
  function openView(){window.ATLAS_APP?.setView('uploads');refreshUploads();$('explorar').scrollIntoView({behavior:'smooth'});}
  async function sendFiles(files) {
    if(uploading){toast('Aguarde o envio atual terminar.');return;}if(!files.length)return;
    uploading=true;let config;try{config=await settings();}catch(error){uploading=false;toast(error.message);return;}let received=0;
    for(const file of files) {
      if(file.size>config.max_upload_bytes || !file.name.toLowerCase().endsWith('.pdf')){toast(`${file.name}: selecione um PDF de até 50 MB.`);continue;}
      $('upload-live').textContent=`Enviando ${file.name}…`;
      try {
        const result=await uploadFile(file,config);
        if(result.duplicate){toast('Este PDF já está no acervo ou na fila de leitura.');if(result.record)await window.ATLAS_APP?.refresh();}
        else received++;
      }catch(error){toast(error.message);}
      await refreshUploads();
    }
    $('upload-live').textContent=received ? `${received} ${received===1 ? 'PDF recebido' : 'PDFs recebidos'}. A identificação será concluída no servidor.` : '';
    uploading=false;$('upload-files').value='';
  }
  async function refreshUploads() {
    if(uploadRefreshing)return uploadRefreshing;
    uploadRefreshing=api.request('/api/uploads').then(data=>{
      const included=new Set(data.uploads.filter(upload=>upload.status==='included').map(upload=>upload.id));
      if(knownIncluded && [...included].some(id=>!knownIncluded.has(id)))window.ATLAS_APP?.refresh();knownIncluded=included;
      clearTimeout(uploadPoll);if(!api.isLive() && data.uploads.some(upload=>['pending','processing'].includes(upload.status)))uploadPoll=setTimeout(refreshUploads,3000);
      $('upload-history').innerHTML=data.uploads.length ? data.uploads.map(upload=>{
        const states={pending:['Na fila','pending'],processing:['Lendo PDF','processing'],review:['Revisão necessária','review'],included:['Incluído no mapa','included'],failed:['Leitura não concluída','failed']};
        const [label,kind]=states[upload.status] || ['A conferir','review'];const analysis=upload.analysis;
        return `<article class="upload-row"><span class="upload-file-icon">↗</span><div class="upload-info"><h4>${escape(upload.filename)}</h4><p>${analysis?.municipio ? escape(analysis.municipio)+' / '+escape(analysis.uf) : 'Identificação do município em andamento'}${analysis?.categorias?.length ? ` · ${analysis.categorias.length} ${analysis.categorias.length===1 ? 'tipo de software' : 'tipos de software'}` : ''}</p><small>Recebido em ${datetime(upload.created_at)}</small>${upload.error ? `<p class="upload-error">${escape(upload.error)}</p>` : ''}</div><span class="upload-status ${kind}">${label}</span><div class="upload-row-actions">${upload.status==='included' ? `<button class="button button-outline" type="button" data-open-record="${escape(upload.record_id)}">Ver no mapa</button>` : ['review','failed'].includes(upload.status) ? `<button class="button button-primary" type="button" data-review-upload="${escape(upload.id)}">Revisar dados</button>` : ''}${upload.status==='failed' ? `<button class="text-button" type="button" data-retry-upload="${escape(upload.id)}">Tentar leitura novamente</button>` : ''}</div></article>`;
      }).join('') : '<div class="history-empty"><h3>O próximo edital pode chegar por aqui.</h3><p>Os PDFs enviados pela equipe aparecerão nesta área.</p></div>';
      $('upload-history').querySelectorAll('[data-open-record]').forEach(button=>button.addEventListener('click',()=>window.ATLAS_APP?.openRecord(button.dataset.openRecord)));
      $('upload-history').querySelectorAll('[data-review-upload]').forEach(button=>button.addEventListener('click',()=>reviewUpload(button.dataset.reviewUpload)));
      $('upload-history').querySelectorAll('[data-retry-upload]').forEach(button=>button.addEventListener('click',async()=>{try{await api.request(`/api/uploads/${encodeURIComponent(button.dataset.retryUpload)}/retry`,{method:'POST',body:{}});await refreshUploads();}catch(error){toast(error.message);}}));
    }).catch(error=>toast(error.message)).finally(()=>{uploadRefreshing=null;});return uploadRefreshing;
  }
  async function prepareReview(data,context) {
    const config=await settings();draft={...context,data};const form=$('review-form');form.reset();
    const names=['numero','processo','municipio','orgao','tipo','publicacao','prazo','valor_estimado','url'];
    for(const name of names)form.elements[name].value=data[name] || (name==='tipo' ? 'Edital' : '');
    form.elements.objeto.value=data.objeto || '';
    if(form.elements.publicacao.value.length>10)form.elements.publicacao.value=data.publicacao.slice(0,10);
    form.elements.prazo.value=data.prazo?.length>10 ? data.prazo.slice(0,16) : '';
    form.elements.manual_status.value=data.manual_status || 'auto';
    const ufs=[...new Set(config.cities.map(c=>c.uf))].sort();form.elements.uf.replaceChildren(new Option('Selecione',''),...ufs.map(uf=>new Option(uf,uf)));form.elements.uf.value=data.uf || '';
    const categories=[...new Set([...config.categories,...(data.categorias || []),data.categoria].filter(Boolean))];
    $('primary-category').replaceChildren(...categories.map(category=>new Option(category,category)));$('primary-category').value=data.categoria || categories[0];
    $('category-checkboxes').innerHTML=categories.map((category,index)=>`<label class="category-check"><input type="checkbox" name="module" value="${escape(category)}" ${(data.categorias || [data.categoria]).includes(category) ? 'checked' : ''}><span>${escape(category)}</span></label>`).join('');
    if(!$('municipalities').children.length)$('municipalities').replaceChildren(...[...new Set(config.cities.map(c=>c.nome))].sort((a,b)=>a.localeCompare(b,'pt-BR')).map(name=>new Option(name,name)));
    form.elements.municipio.onchange=()=>{const choices=config.cities.filter(c=>normalize(c.nome)===normalize(form.elements.municipio.value));if(choices.length===1)form.elements.uf.value=choices[0].uf;};
    form.elements.participation_platform.value=data.participation?.platform || '';
    form.elements.participation_url.value=data.participation?.url || '';
    form.elements.participation_instructions.value=data.participation?.instructions || '';
    $('review-title').textContent=context.kind==='record' ? 'Revise as informações.' : 'Confira as conexões.';
    $('review-description').textContent=context.kind==='record' ? 'As alterações serão compartilhadas com toda a equipe.' : 'Confirme cidade, softwares e informações do edital para incluir no mapa.';
    $('save-review').textContent=context.kind==='record' ? 'Salvar alterações' : 'Salvar e incluir no mapa';
    $('review-error').hidden=true;$('save-review').disabled=false;
    const link=context.documentId ? `/api/documents/${encodeURIComponent(context.documentId)}` : safeURL(data.pdf_url);
    $('review-pdf').hidden=!link;if(link)$('review-pdf').href=link;
    $('review-warnings').innerHTML=(data.warnings || []).map(warning=>`<p>${escape(warning)}</p>`).join('');
    $('review-dialog').showModal();
  }
  async function reviewUpload(id){try{const {upload}=await api.request(`/api/uploads/${encodeURIComponent(id)}`);if(['pending','processing'].includes(upload.status))return toast('Aguarde a conclusão da leitura.');await prepareReview({...upload.analysis,numero:upload.analysis?.numero || upload.filename},{kind:'upload',id,documentId:upload.document_id});}catch(error){toast(error.message);}}
  async function editRecord(id){try{const {record}=await api.request(`/api/records/${encodeURIComponent(id)}`);await prepareReview(record,{kind:'record',id,version:record.version,documentId:record.document_id});}catch(error){toast(error.message);}}
  $('review-form').addEventListener('submit',async event=>{
    event.preventDefault();if(!draft)return;const form=event.currentTarget,fields=Object.fromEntries(new FormData(form));
    fields.categorias=[fields.categoria,...Array.from(form.querySelectorAll('input[name=module]:checked')).map(input=>input.value)];if(fields.extra_category.trim())fields.categorias.push(fields.extra_category.trim());fields.categorias=[...new Set(fields.categorias)];
    if(fields.participation_url || fields.participation_instructions)fields.participation={mode:'propostas',platform:fields.participation_platform,url:fields.participation_url,instructions:fields.participation_instructions};
    $('save-review').disabled=true;$('review-error').hidden=true;
    try{const endpoint=draft.kind==='record' ? `/api/records/${encodeURIComponent(draft.id)}` : `/api/uploads/${encodeURIComponent(draft.id)}/confirm`;const result=await api.request(endpoint,{method:draft.kind==='record' ? 'PUT' : 'POST',body:{...fields,...(draft.kind==='record' ? {version:draft.version} : {})}});$('review-dialog').close();toast('Edital salvo no acervo compartilhado.');await window.ATLAS_APP?.openRecord(result.record.id);await refreshUploads();}catch(error){$('review-error').textContent=error.message;$('review-error').hidden=false;}finally{$('save-review').disabled=false;}
  });
  function humanError(message){if(/429|limite/i.test(message))return 'A fonte limitou as consultas. O acervo foi preservado.';if(/interativo|403|restr/i.test(message))return 'O portal exige consulta manual ou restringe a leitura automática.';if(/Fonte respondeu|fetch|timeout|network|Unexpected|JSON/i.test(message))return 'A consulta da fonte ficou indisponível. Os dados existentes foram mantidos.';return message;}
  async function refreshSources(){if(sourceRefreshing)return sourceRefreshing;sourceRefreshing=api.request('/api/sync/state').then(data=>{
    const cards=[['pncp','PNCP','Portal Nacional de Contratações Públicas'],['municipais','Portais municipais','Conferência de registros das prefeituras'],['pci','PCI Concursos','Não consulta licitações neste MCP']];
    $('source-status-cards').innerHTML=cards.map(([key,title,description])=>{const source=data.sources[key] || {},labels={ok:'Consultado',partial:'Consulta parcial',error:'Indisponível',out_of_scope:'Fora deste catálogo'};return `<article class="source-card"><div><h3>${title}</h3><p>${description}</p><small>Última consulta concluída: ${datetime(source.last_success_at)}</small></div><span class="source-badge ${escape(source.status || '')}">${labels[source.status] || (key==='pci' ? 'Fora deste catálogo' : 'Aguardando consulta')}</span></article>`;}).join('');
    const job=data.job,details=job?.details || {},labels={running:'Consulta em andamento',completed:'Consulta concluída',partial:'Consulta concluída parcialmente',failed:'Consulta indisponível',interrupted:'Consulta interrompida'};
    $('sync-progress').textContent=job ? `${labels[job.status] || job.status} · ${details.added || 0} novos registros · ${details.checked || 0} verificados` : 'A primeira consulta ainda não foi concluída.';
    $('sync-now').disabled=job?.status==='running';clearTimeout(sourcePoll);if(!api.isLive() && job?.status==='running')sourcePoll=setTimeout(()=>{refreshSources();window.ATLAS_APP?.refresh();},5000);
    $('sync-errors').innerHTML=(details.errors || []).slice(0,8).map(error=>`<p><strong>${escape(error.source)}${error.city ? ' · '+escape(error.city) : ''}</strong><br>${escape(humanError(error.message))}</p>`).join('');
    if(job?.status==='running')$('workspace-meta').textContent='CONSULTANDO FONTES OFICIAIS';else $('workspace-meta').textContent=data.schedule_fixed ? 'ATUALIZAÇÃO AUTOMÁTICA DIÁRIA · 7H' : `ATUALIZAÇÃO AUTOMÁTICA ${data.auto_sync ? 'ATIVA' : 'PAUSADA'} · ${data.interval_minutes/60}H`;
    return data;
  }).catch(error=>toast(error.message)).finally(()=>{sourceRefreshing=null;});return sourceRefreshing;}
  async function openSources(){try{const [config,current]=await Promise.all([settings(),refreshSources()]);const form=$('sync-settings');form.elements.auto_sync.checked=current.auto_sync;form.elements.interval_minutes.value=String(current.interval_minutes);if(current.schedule_fixed && !form.elements.interval_minutes.querySelector('option[value="1440"]'))form.elements.interval_minutes.add(new Option('Uma vez por dia (7h)','1440'));form.elements.interval_minutes.value=String(current.interval_minutes);form.elements.auto_sync.disabled=form.elements.interval_minutes.disabled=Boolean(current.schedule_fixed);const ids=new Set(current.monitored_cities);$('monitored-cities').replaceChildren(...config.cities.sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR') || a.uf.localeCompare(b.uf)).map(city=>{const option=new Option(`${city.nome} / ${city.uf}`,city.codigo_ibge);option.selected=ids.has(city.codigo_ibge);return option;}));$('sync-dialog').showModal();}catch(error){toast(error.message);}}
  $('sync-settings').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget;try{await api.request('/api/settings',{method:'PUT',body:{auto_sync:form.elements.auto_sync.checked,interval_minutes:Number(form.elements.interval_minutes.value),monitored_cities:Array.from($('monitored-cities').selectedOptions).map(option=>option.value)}});settingsPromise=null;await refreshSources();toast('Configuração de atualização salva.');}catch(error){toast(error.message);}});
  $('sync-now').addEventListener('click',async()=>{try{$('sync-now').disabled=true;await api.request('/api/sync',{method:'POST',body:{}});await refreshSources();}catch(error){toast(error.message);$('sync-now').disabled=false;}});
  $('nav-upload').addEventListener('click',openView);$('refresh-uploads').addEventListener('click',refreshUploads);$('nav-sources').addEventListener('click',openSources);$('logout').addEventListener('click',()=>api.logout().catch(error=>toast(error.message)));
  document.querySelectorAll('[data-close-dialog]').forEach(button=>button.addEventListener('click',()=>$(button.dataset.closeDialog).close()));
  const zone=$('upload-dropzone'),input=$('upload-files');zone.addEventListener('click',event=>{if(event.target!==input)input.click();});zone.addEventListener('keydown',event=>{if(event.key==='Enter' || event.key===' '){event.preventDefault();input.click();}});input.addEventListener('change',()=>sendFiles(Array.from(input.files)));
  zone.addEventListener('dragover',event=>{event.preventDefault();zone.classList.add('drag-over');});zone.addEventListener('dragleave',()=>zone.classList.remove('drag-over'));zone.addEventListener('drop',event=>{event.preventDefault();zone.classList.remove('drag-over');sendFiles(Array.from(event.dataTransfer.files));});
  window.addEventListener('atlas:ready',()=>{refreshUploads();refreshSources();});
  window.AtlasSystem={toast,refreshUploads,refreshSources,editRecord,reviewUpload,openSources};
})();
