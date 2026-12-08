(async () => {
  'use strict';
  await window.AtlasAPI.initialize();
  const [initialSnapshot,geography]=await Promise.all([window.AtlasAPI.request('/api/records'),window.AtlasAPI.request('/assets/brazil-geography.json')]);
  let snapshot=initialSnapshot;
  await document.fonts.ready;
  const records=snapshot.records;
  window.ATLAS_EDITAIS=records;
  let featuredId = '54682836000142-1-000054/2026';
  const originalCities = ['São João da Boa Vista', 'Aguaí', 'Vargem Grande do Sul', 'Mococa', 'Caconde', 'Águas da Prata', 'Santo Antônio do Jardim', 'Andradas', 'Poços de Caldas'];
  let cityOrder=[...originalCities];
  const categoriesOf=record=>Array.isArray(record.categorias) && record.categorias.length ? record.categorias : [record.categoria];
  const referenceOf=record=>record.publicacao || record.data_envio || record.created_at || '';
  const regionLabel=uf=>geography.states.features.find(feature=>feature.properties.uf===uf)?.properties.name || uf;
  const $ = id => document.getElementById(id);
  const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const money = value => typeof value === 'number' && value > 0 ? value.toLocaleString('pt-BR', { style:'currency', currency:'BRL', maximumFractionDigits:2 }) : 'Não divulgado';
  const formatDate = value => /^\d{4}-\d{2}-\d{2}/.test(value || '') ? new Date(`${value.slice(0,10)}T12:00:00`).toLocaleDateString('pt-BR') : 'Não informada';
  const safeURL = value => /^https?:\/\//i.test(value || '') ? value : '';
  const formatTime=value=>value ? `${formatDate(value)}${value.length>10 ? ' às '+value.slice(11,16) : ''}` : 'Não informado';
  const checkedTime=value=>value ? new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'}) : 'A confirmar';
  const localURL = value => value && !value.includes(':') && !value.replace(/\\/g,'/').split('/').includes('..') ? value.replace(/\\/g,'/').split('/').map(encodeURIComponent).join('/') : '';
  const categoryMeta = new Map([
    ['Gestão pública integrada / ERP / SIAFIC', ['Gestão pública · ERP', '#c6b3e3']],
    ['Saúde pública / SAMU', ['Saúde pública', '#a6c9d4']],
    ['RH / ponto / frequência / consignações', ['RH & ponto eletrônico', '#d9c795']],
    ['Tributário / VAF', ['Tributos · VAF', '#d2b79a']],
    ['Trânsito / multas / frota', ['Trânsito & frotas', '#9dc3b7']],
    ['Assistência social / SUAS', ['Assistência social', '#d0b1be']],
    ['Censo previdenciário — software e aplicativo', ['Censo previdenciário', '#a9c998']],
    ['Ouvidoria / e-SIC / publicação oficial', ['Ouvidoria & transparência', '#a9d1b9']],
    ['Compras / licitações / contratos / pesquisa de preços', ['Compras & contratos', '#b3bfe0']],
    ['Cadastro municipal / gestão SaaS / integração de bases', ['Cadastro municipal', '#cbbda4']],
    ['Obras públicas / orçamento de obras', ['Obras públicas', '#c6ba9a']],
    ['Terceiro setor / prestação de contas / AUDESP', ['Terceiro setor · AUDESP', '#b0cfb0']],
    ['Software — escopo a detalhar', ['Escopo a detalhar', '#8f9e89']],
    ['Receitas / geração e liquidação de guias', ['Receitas & guias', '#b3b3d8']],
    ['Controle interno', ['Controle interno', '#b9cba0']],
    ['Saneamento / leitura / faturamento / qualidade da água', ['Saneamento', '#8fbcc4']],
    ['Educação / gestão acadêmica / avaliações', ['Educação', '#cfbe94']],
    ['Processos legislativos / gestão documental', ['Legislativo & documentos', '#c9d7a7']],
    ['Gestão esportiva', ['Gestão esportiva', '#c7bbd2']],
    ['Previdência / investimentos do RPPS', ['Previdência · RPPS', '#a6c19a']],
    ['Infraestrutura de TI / redes / segurança', ['Infraestrutura de TI', '#b3c0cf']],
  ]);
  const shortCategory = name => (categoryMeta.get(name) || [String(name).length>32 ? String(name).slice(0,30)+'…' : name,'#a9c19b'])[0];
  const categoryColor = name => (categoryMeta.get(name) || [name,'#a9c19b'])[1];
  const shortTitle = value => String(value || '').replace(/Pregão Eletrônico\s*-?\s*/i,'Pregão ').replace(/Edital nº\s*/i,'Edital ').replace(/\s+—.*$/,'');
  const state = { region:'', city:'', category:'', status:'', year:'', search:'', onlyEditals:true, onlyPDFs:false, view:'map', layout:'brazil', sort:'recent', selected:featuredId, context:null, focus:null };
  const byId = new Map(records.map(record => [record.id, record]));
  let visible = [];
  let modalReturnFocus = null;

  function filtered(ignoreCategory=false) {
    const terms = normalize(state.search).trim().split(/\s+/).filter(Boolean);
    return records.filter(record =>
      (!state.onlyEditals || record.tipo === 'Edital') &&
      (!state.onlyPDFs || Boolean(record.pdf_local)) &&
      (!state.region || record.uf === state.region) &&
      (!state.city || record.municipio === state.city) &&
      (ignoreCategory || !state.category || categoriesOf(record).includes(state.category)) &&
      (!state.status || (state.status==='open' ? record.status?.accepts_proposals===true : state.status==='closed' ? ['encerrado','homologado'].includes(record.status?.code) : state.status==='suspended' ? ['suspenso','cancelado'].includes(record.status?.code) : state.status==='future' ? record.status?.code==='previsto' : record.status?.accepts_proposals==null)) &&
      (!state.year || referenceOf(record).slice(0,4) === state.year) &&
      terms.every(term => normalize(`${record.municipio} ${record.numero} ${record.orgao} ${record.categoria} ${record.objeto} ${record.processo}`).includes(term))
    );
  }

  function sorted(data) {
    const result = [...data];
    if (state.sort === 'city') return result.sort((a,b) => a.municipio.localeCompare(b.municipio,'pt-BR') || (b.publicacao || '').localeCompare(a.publicacao || ''));
    if (state.sort === 'value') return result.sort((a,b) => (b.valor_estimado || 0) - (a.valor_estimado || 0));
    return result.sort((a,b) => referenceOf(b).localeCompare(referenceOf(a)));
  }

  function populateFilters() {
    cityOrder=[...originalCities.filter(city=>records.some(r=>r.municipio===city)),...[...new Set(records.map(r=>r.municipio))].filter(city=>!originalCities.includes(city)).sort((a,b)=>a.localeCompare(b,'pt-BR'))];
    $('metric-editals').textContent = records.filter(r => r.tipo === 'Edital').length;
    $('metric-cities').textContent = String(new Set(records.map(r => r.municipio)).size).padStart(2,'0');
    $('metric-types').textContent = new Set(records.flatMap(categoriesOf)).size;
    $('city-filter').replaceChildren(new Option('Todas as cidades',''));
    $('category-filter').replaceChildren(new Option('Todos os tipos',''));
    $('region-filters').replaceChildren();$('year-filters').replaceChildren();
    for (const city of cityOrder) if (records.some(r => r.municipio === city)) $('city-filter').add(new Option(city,city));
    $('list-city-filter').replaceChildren(...Array.from($('city-filter').options,option=>option.cloneNode(true)));
    for (const category of [...new Set(records.flatMap(categoriesOf))].sort((a,b) => a.localeCompare(b,'pt-BR'))) $('category-filter').add(new Option(shortCategory(category),category));
    $('list-category-filter').replaceChildren(...Array.from($('category-filter').options,option=>option.cloneNode(true)));
    for (const [value,label] of [['','Todas as regiões'],...[...new Set(records.map(r=>r.uf))].sort().map(uf=>[uf,regionLabel(uf)])]) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'region-button'; button.dataset.region = value;
      button.innerHTML = `<i></i><span>${escape(label)}</span><b></b>`;
      button.addEventListener('click', () => {
        state.region = value;
        if (state.city && !records.some(r => r.municipio === state.city && (!value || r.uf === value))) state.city = '';
        state.context = value ? { kind:'region', value } : null;
        state.selected = null; state.focus = null; update();
      });
      $('region-filters').append(button);
    }
    for (const value of ['',...[...new Set(records.map(r=>referenceOf(r).slice(0,4)))].filter(y=>/^\d{4}$/.test(y)).sort()]) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = `year-button${value ? '' : ' all'}`; button.textContent = value || 'Todos os anos'; button.dataset.year = value;
      button.addEventListener('click', () => { state.year = value; state.selected = null; update(); });
      $('year-filters').append(button);
    }
  }
  function setupFilters() {
    populateFilters();
    for(const id of ['city-filter','list-city-filter'])$(id).addEventListener('change', event => {
      state.city = event.target.value; state.selected = null;
      if(state.city && state.region && !records.some(record=>record.municipio===state.city && record.uf===state.region))state.region='';
      state.context = state.city ? { kind:'city', value:state.city } : state.category ? { kind:'category', value:state.category } : null;
      state.focus = null; update();
    });
    for(const id of ['category-filter','list-category-filter'])$(id).addEventListener('change', event => {
      state.category = event.target.value; state.selected = null;
      state.context = state.category ? { kind:'category', value:state.category } : state.city ? { kind:'city', value:state.city } : null;
      state.focus = null; update();
    });
    let searchTimer;
    $('search').addEventListener('input', event => {
      clearTimeout(searchTimer); const value = event.target.value;
      searchTimer = setTimeout(() => { state.search = value; state.selected = null; update(); },120);
    });
    $('only-editals').addEventListener('change', event => { state.onlyEditals = event.target.checked; state.selected = null; update(); });
    $('only-pdfs').addEventListener('change', event => { state.onlyPDFs = event.target.checked; state.selected = null; update(); });
    $('sort-records').addEventListener('change', event => { state.sort = event.target.value; renderList(); });
    $('status-filter').addEventListener('change',event=>{state.status=event.target.value;state.selected=null;update();});
  }

  function updateFilters() {
    $('city-filter').value = state.city; $('category-filter').value = state.category;
    $('list-city-filter').value=state.city;$('list-category-filter').value=state.category;
    $('status-filter').value=state.status;
    $('search').value = state.search; $('only-editals').checked = state.onlyEditals; $('only-pdfs').checked = state.onlyPDFs;
    document.querySelectorAll('[data-region]').forEach(button => {
      const active = button.dataset.region === state.region;
      button.classList.toggle('active',active); button.setAttribute('aria-pressed',String(active));
      button.querySelector('b').textContent = records.filter(r => (!state.onlyEditals || r.tipo === 'Edital') && (!button.dataset.region || r.uf === button.dataset.region)).length;
    });
    document.querySelectorAll('[data-year]').forEach(button => {
      const active = button.dataset.year === state.year;
      button.classList.toggle('active',active); button.setAttribute('aria-pressed',String(active));
    });
    $('stage-eyebrow').textContent = state.city ? `${state.city} · ${records.find(r => r.municipio === state.city)?.uf || ''}` : state.region ? regionLabel(state.region) : 'TODAS AS REGIÕES';
    $('stage-title').textContent = state.category ? shortCategory(state.category) : state.city ? 'As demandas da cidade' : 'Oportunidades por território';
    $('result-count').textContent = `${visible.length} ${state.onlyEditals ? (visible.length === 1 ? 'edital' : 'editais') : (visible.length === 1 ? 'registro' : 'registros')}`;
    $('graph-empty').hidden = visible.length > 0; $('list-empty').hidden = visible.length > 0;
  }

  function update() {
    visible = sorted(filtered()); updateFilters(); renderList(); renderInspector(); renderRanking();
    if (state.view === 'map') buildGraph();
    window.ATLAS_READY = true;
    window.dispatchEvent(new CustomEvent('atlas:update', { detail:{ count:visible.length, view:state.view } }));
  }

  function reset() {
    Object.assign(state,{ region:'', city:'', category:'', status:'', year:'', search:'', onlyEditals:true, onlyPDFs:false, selected:featuredId, context:null, focus:null });
    update();
  }

  function setView(view) {
    state.view = view;
    $('workspace-body').hidden=view==='uploads';$('software-ranking').hidden=view!=='ranking';$('uploads-view').hidden=view!=='uploads';
    $('map-view').hidden = view !== 'map'; $('list-view').hidden = view !== 'list';
    for (const [id,value] of [['view-map','map'],['view-list','list'],['view-ranking','ranking'],['view-uploads','uploads']]) {
      $(id).classList.toggle('active',view === value); $(id).setAttribute('aria-pressed',String(view === value));
    }
    if (view === 'map') requestAnimationFrame(buildGraph);
    renderList();
  }

  function status(record) {
    if(record.status)return {label:record.status.label,current:record.status.accepts_proposals===true};
    const date = (record.prazo || '').slice(0,10);
    const today = new Date(); const localDay = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
    if (record.id === featuredId && date >= localDay) return { label:`Prazo informado: ${formatDate(record.prazo)} às ${(record.prazo || '').slice(11,16)}`, current:true };
    if (/resultado|homolog|adjudic/i.test(record.situacao || '')) return { label:'Documento de resultado publicado', current:false };
    if (date && date < localDay) return { label:'Prazo registrado encerrado', current:false };
    if (date && date >= localDay) return { label:`Prazo cadastrado: ${formatDate(date)}`, current:false };
    return { label:'Situação a conferir na fonte oficial', current:false };
  }

  function recordCard(record, compact = false) {
    if (compact) return `<button class="selection-card" type="button" data-record="${escape(record.id)}"><span>${escape(record.municipio)} · ${record.uf}</span><strong>${escape(shortTitle(record.numero))}${icon('chevron')}</strong><small>${escape(shortCategory(record.categoria))}</small><small class="record-status">${escape(status(record).label)}</small></button>`;
    return `<button class="record-card ${state.selected === record.id ? 'is-selected' : ''}" type="button" data-record="${escape(record.id)}"><div class="record-card-top"><span class="record-card-location">${icon('pin')}${escape(record.municipio)} · ${record.uf}</span><span class="record-card-type">${record.tipo === 'Edital' ? 'EDITAL' : record.tipo === 'Escopo a confirmar' ? 'A CONFIRMAR' : 'CONTRATAÇÃO DIRETA'}</span></div><h3>${escape(record.numero)}</h3><p>${escape(shortCategory(record.categoria))}${categoriesOf(record).length>1 ? ` · +${categoriesOf(record).length-1} tipos` : ''}</p><div class="record-status ${record.status?.accepts_proposals ? 'current' : ''}">${escape(status(record).label)}</div><div class="record-card-bottom"><span>${record.publicacao ? 'Ref.' : 'Envio'} ${formatDate(referenceOf(record))}</span><span class="card-value">${money(record.valor_estimado)}</span>${record.pdf_local ? '<span>PDF salvo</span>' : ''}${icon('up-right')}</div></button>`;
  }

  function bindCards(container) {
    container.querySelectorAll('[data-record]').forEach(button => button.addEventListener('click', () => selectRecord(button.dataset.record)));
  }

  function renderList() {
    $('record-list').innerHTML = sorted(visible).map(record => recordCard(record)).join('');
    bindCards($('record-list'));
  }

  function selectRecord(id) {
    if (!byId.has(id)) return;
    state.selected = id; state.focus = `record:${id}`;
    renderInspector(); renderList(); highlightGraph(state.focus);
    if (window.innerWidth <= 1000) $('inspector').scrollIntoView({ behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block:'start' });
  }

  function renderInspector() {
    const container = $('inspector-content'); container.className = 'inspector-content';
    const record = state.selected && byId.get(state.selected);
    if (record) {
      const recordStatus = status(record);
      const url = safeURL(record.url); const pdfURL = safeURL(record.pdf_url); const local = localURL(record.pdf_local);
      const notes = String(record.observacoes || '').replace(/Dados do índice oficial PNCP e lista de anexos; consulta detalhada limitada por erro de acesso\/429\./g,'').trim();
      const object = String(record.objeto || '').replace(/^\[Portal de Compras Públicas\]\s*-\s*/i,'');
      container.innerHTML = `<div class="inspector-top"><span class="eyebrow">${record.id === featuredId ? 'EDITAL EM DESTAQUE' : 'DETALHES DO REGISTRO'}</span><button id="inspector-back" class="icon-button" type="button" aria-label="Voltar aos resultados">${icon('close')}</button></div><div class="inspector-main"><div class="inspector-symbol">${icon('file')}</div><p class="detail-location">${icon('pin')}${escape(record.municipio)} · ${record.uf}</p><h2 class="detail-title">${escape(shortTitle(record.numero))}</h2><p class="detail-category">${escape(shortCategory(record.categoria))}</p><div class="detail-status ${recordStatus.current ? 'is-current' : ''}">${icon('clock')}<span>${escape(recordStatus.label)}</span></div><dl class="detail-fields"><div><dt>Valor estimado</dt><dd>${money(record.valor_estimado)}</dd></div><div><dt>Referência da fonte</dt><dd>${formatDate(record.publicacao)}</dd></div><div><dt>Processo</dt><dd>${escape(record.processo || 'Consultar edital')}</dd></div><div><dt>Órgão</dt><dd>${escape(record.orgao)}</dd></div></dl></div><div class="inspector-secondary"><h3 class="detail-section-title">O QUE A SOLUÇÃO PRECISA ATENDER</h3><p class="detail-description">${escape(object)}</p><div class="detail-actions">${url ? `<a class="button button-primary" href="${escape(url)}" target="_blank" rel="noopener noreferrer">Ver na fonte oficial ${icon('up-right')}</a>` : ''}${pdfURL ? `<a class="button button-outline" href="${escape(pdfURL)}" target="_blank" rel="noopener noreferrer">Abrir documento oficial ${icon('file')}</a>` : ''}${local ? `<a class="button button-outline" href="${escape(local)}" target="_blank" rel="noopener">PDF do acervo local ${icon('download')}</a>` : ''}</div>${notes ? `<details class="detail-extra"><summary>Contexto deste registro</summary><p>${escape(notes)}</p></details>` : ''}<p class="detail-footnote">Pesquisa de 30/11/2026. Confira os avisos e retificações mais recentes antes de participar.</p></div>`;
      const fields=container.querySelector('.detail-fields');
      const reference=fields.children[1];reference.querySelector('dt').textContent=record.publicacao ? 'Publicação / referência' : 'Adicionado em';reference.querySelector('dd').textContent=formatDate(referenceOf(record));
      fields.insertAdjacentHTML('beforeend',`<div><dt>Aceita propostas?</dt><dd>${record.status?.accepts_proposals===true ? 'Sim, conforme prazo registrado' : record.status?.accepts_proposals===false ? 'Não' : 'A confirmar'}</dd></div><div><dt>Limite de envio</dt><dd>${escape(formatTime(record.prazo))}</dd></div><div><dt>Consulta da fonte</dt><dd>${escape(checkedTime(record.source_checked_at))}</dd></div>`);
      if(categoriesOf(record).length>1)container.querySelector('.detail-category').insertAdjacentHTML('afterend',`<div class="detail-tags">${categoriesOf(record).map(type=>`<span>${escape(shortCategory(type))}</span>`).join('')}</div>`);
      const join=record.participation || {},joinURL=safeURL(join.url);
      container.querySelector('.detail-actions').insertAdjacentHTML('beforebegin',`<div class="participation-panel"><h3 class="detail-section-title">COMO PARTICIPAR</h3><p>${escape(join.instructions || 'Consulte a fonte oficial para conferir cadastro, documentos e envio da proposta.')}</p>${joinURL ? `<a class="text-button" href="${escape(joinURL)}" target="_blank" rel="noopener noreferrer">${escape(join.platform || 'Acessar participação')} ↗</a>` : ''}</div>`);
      container.querySelector('.detail-actions').insertAdjacentHTML('beforeend',`<button class="button button-outline" id="edit-record" type="button">Revisar informações ${icon('chevron')}</button>`);
      container.querySelector('.detail-footnote').textContent=record.status?.note || 'Confira o aviso e a retificação mais recentes na fonte oficial antes de participar.';
      $('edit-record').addEventListener('click',()=>window.AtlasSystem?.editRecord(record.id));
      $('inspector-back').addEventListener('click', () => { state.selected = null; state.focus = null; renderInspector(); renderList(); highlightGraph(null); });
      return;
    }
    let title = 'O território, em detalhe.'; let subtitle = 'Escolha uma cidade no mapa ou explore os editais abaixo.'; let eyebrow = 'EDITAIS DO TERRITÓRIO';
    const countLabel=`${visible.length} ${state.onlyEditals ? (visible.length===1?'edital':'editais') : (visible.length===1?'registro':'registros')}`;
    if (state.context?.kind === 'city' || state.city) {
      title = state.city || state.context.value; subtitle = `${countLabel} ${visible.length===1?'conectado':'conectados'} à cidade, dentro dos filtros selecionados.`; eyebrow = 'DEMANDAS DA CIDADE';
    } else if (state.context?.kind === 'category' || state.category) {
      title = shortCategory(state.category || state.context.value); subtitle = `${new Set(visible.map(r => r.municipio)).size} cidades com demandas relacionadas a este tipo de software.`; eyebrow = 'UM TIPO, VÁRIAS POSSIBILIDADES';
    } else if (state.region) {
      title = regionLabel(state.region); subtitle = 'Explore as demandas das cidades pesquisadas neste estado.'; eyebrow = 'EDITAIS DO ESTADO';
    }
    container.innerHTML = `<div class="inspector-top"><span class="eyebrow">${eyebrow}</span><span class="text-button">${countLabel}</span></div><div class="selection-heading-block"><div class="inspector-symbol">${icon('network')}</div><h2 class="detail-title">${escape(title)}</h2></div><p class="selection-caption">${escape(subtitle)}</p><div class="selection-list">${sorted(visible).map(r => recordCard(r,true)).join('') || '<p class="selection-caption">Nenhum registro corresponde aos filtros.</p>'}</div><p class="detail-footnote">Clique em um edital para consultar o objeto, o prazo e os documentos oficiais.</p>`;
    bindCards(container);
  }

  // Ranking dos tipos de software: conta os editais que pedem cada tipo com todos os filtros, menos o de tipo,
  // para que o tipo escolhido continue comparável aos demais. Cada edital conta uma vez por tipo.
  let rankingExpanded=false;
  const RANKING_TOP=10;
  function softwareRanking() {
    const scope=filtered(true),counts=new Map();
    for (const record of scope) for (const category of new Set(categoriesOf(record).filter(Boolean))) {
      const entry=counts.get(category) || { category,count:0,cities:new Set() };
      entry.count++; entry.cities.add(record.municipio); counts.set(category,entry);
    }
    const ranked=[...counts.values()].sort((a,b)=>b.count-a.count || shortCategory(a.category).localeCompare(shortCategory(b.category),'pt-BR'));
    ranked.forEach((entry,index)=>{ entry.position=index && entry.count===ranked[index-1].count ? ranked[index-1].position : index+1; });
    return { ranked,total:scope.length };
  }
  function renderRanking() {
    const { ranked,total }=softwareRanking(),list=$('ranking-list'),more=$('ranking-more');
    const noun=state.onlyEditals ? ['edital','editais'] : ['registro','registros'];
    const plural=count=>`${count} ${count===1 ? noun[0] : noun[1]}`;
    const max=ranked[0]?.count || 1;
    let shown=rankingExpanded ? ranked : ranked.slice(0,RANKING_TOP);
    // O tipo selecionado sempre aparece, mesmo fora dos primeiros colocados.
    if (state.category && !shown.some(entry=>entry.category===state.category)) shown=[...shown,...ranked.filter(entry=>entry.category===state.category)];
    list.replaceChildren(...shown.map(entry=>{
      const item=document.createElement('li'),button=document.createElement('button'),active=entry.category===state.category;
      const share=total ? Math.round(entry.count/total*100) : 0;
      button.type='button'; button.className='ranking-row'; button.dataset.category=entry.category;
      button.setAttribute('aria-pressed',String(active));
      button.setAttribute('aria-label',`${entry.position}º · ${shortCategory(entry.category)}: ${plural(entry.count)} (${share}% de ${plural(total)}), em ${entry.cities.size} ${entry.cities.size===1 ? 'cidade' : 'cidades'}. ${active ? 'Clique para remover o filtro.' : 'Clique para filtrar.'}`);
      button.dataset.tip=`<strong>${escape(entry.category)}</strong><small>${plural(entry.count)} · ${share}% de ${plural(total)}<br>${entry.cities.size} ${entry.cities.size===1 ? 'cidade' : 'cidades'}: ${escape([...entry.cities].sort((a,b)=>a.localeCompare(b,'pt-BR')).join(', '))}</small>`;
      button.innerHTML=`<span class="ranking-position">${entry.position}º</span><span class="ranking-name">${escape(shortCategory(entry.category))}</span><span class="ranking-track"><i class="ranking-bar"></i></span><span class="ranking-value">${entry.count}</span>`;
      button.querySelector('.ranking-bar').style.width=`${Math.max(entry.count/max*100,2)}%`;
      item.append(button); return item;
    }));
    list.classList.toggle('has-selection',Boolean(state.category));
    $('ranking-empty').hidden=ranked.length>0;
    more.hidden=ranked.length<=RANKING_TOP;
    more.textContent=rankingExpanded ? 'Mostrar só os 10 primeiros' : `Ver todos os ${ranked.length} tipos`;
    more.setAttribute('aria-expanded',String(rankingExpanded));
    $('ranking-tooltip').hidden=true;
  }
  function setupRanking() {
    const list=$('ranking-list'),tooltip=$('ranking-tooltip'),section=$('software-ranking');
    const show=(row,x,y)=>{
      tooltip.innerHTML=row.dataset.tip; tooltip.hidden=false;
      const box=section.getBoundingClientRect(),width=tooltip.offsetWidth;
      tooltip.style.left=`${Math.min(Math.max(x-box.left+14,8),box.width-width-8)}px`;
      tooltip.style.top=`${y-box.top+16}px`;
    };
    list.addEventListener('pointermove',event=>{const row=event.target.closest('.ranking-row');if(row)show(row,event.clientX,event.clientY);else tooltip.hidden=true;});
    list.addEventListener('pointerleave',()=>{tooltip.hidden=true;});
    list.addEventListener('focusin',event=>{const row=event.target.closest('.ranking-row');if(!row)return;const rect=row.querySelector('.ranking-track').getBoundingClientRect();show(row,rect.left,rect.bottom-8);});
    list.addEventListener('focusout',()=>{tooltip.hidden=true;});
    list.addEventListener('click',event=>{
      const row=event.target.closest('.ranking-row');if(!row)return;
      state.category=state.category===row.dataset.category ? '' : row.dataset.category;
      state.context=state.category ? { kind:'category',value:state.category } : state.city ? { kind:'city',value:state.city } : null;
      state.selected=null; state.focus=null; update();
      // Pelo teclado, o foco continua no mesmo tipo depois de redesenhar a lista.
      if(event.detail===0)list.querySelector(`.ranking-row[data-category="${CSS.escape(row.dataset.category)}"]`)?.focus({preventScroll:true});
    });
    $('ranking-more').addEventListener('click',()=>{rankingExpanded=!rankingExpanded;renderRanking();});
  }

  let geographicMap;
  function setMapMode(mode,render=true) {
    state.layout=mode;
    for(const [id,value] of [['layout-city','brazil'],['layout-type','region']]){ $(id).classList.toggle('active',mode===value);$(id).setAttribute('aria-pressed',String(mode===value)); }
    if(render){buildGraph();geographicMap?.fit(mode);}
  }
  function buildGraph() {
    if(state.view!=='map' || !geographicMap)return;
    geographicMap.update(visible,{mode:state.layout,region:state.region,city:state.city,selected:state.selected});
  }
  function highlightGraph(id) {geographicMap?.focus(id?.startsWith('record:') ? id.slice(7) : null);}
  function setupGraphInteraction() {
    geographicMap=new window.AtlasBrazilMap({data:geography,categoryName:shortCategory,
      onMode:setMapMode,
      onCity:city=>{state.city=city.name;state.region=city.uf;state.context={kind:'city',value:city.name};state.selected=null;state.focus=null;setMapMode('region',false);update();},
      onState:uf=>{state.region=uf;state.city='';state.context={kind:'region',value:uf};state.selected=null;state.focus=null;setMapMode('region',false);update();}
    });
    $('layout-city').addEventListener('click',()=>setMapMode('brazil'));
    $('layout-type').addEventListener('click',()=>setMapMode('region'));
  }

  function setupNavigation() {
    $('view-map').addEventListener('click', () => setView('map'));
    $('view-list').addEventListener('click', () => setView('list'));
    $('view-ranking').addEventListener('click', () => setView('ranking'));
    $('view-uploads').addEventListener('click',()=>{setView('uploads');window.AtlasSystem?.refreshUploads();});
    $('nav-list').addEventListener('click', () => { setView('list'); $('explorar').scrollIntoView({ behavior:'smooth' }); });
    $('reset-filters').addEventListener('click',reset); $('empty-reset').addEventListener('click',reset);
    $('featured-open').addEventListener('click', () => {
      Object.assign(state,{ region:'', city:byId.get(featuredId)?.municipio || '',category:'',year:'',search:'',status:'',onlyEditals:true,onlyPDFs:false,selected:featuredId,context:null,focus:`record:${featuredId}` });
      setView('map'); update(); $('explorar').scrollIntoView({ behavior:'smooth' });
    });
    $('explore-software').addEventListener('click', () => { reset(); setView('map'); $('layout-type').click();if(window.innerWidth<=720){$('filters').classList.add('mobile-open');$('mobile-filters').setAttribute('aria-expanded','true');}$('explorar').scrollIntoView({ behavior:'smooth' });$('category-filter').focus({preventScroll:true}); });
    $('mobile-filters').addEventListener('click', () => {
      const open = $('filters').classList.toggle('mobile-open'); $('mobile-filters').setAttribute('aria-expanded',String(open));
    });
    const dialog = $('sources-dialog');
    document.querySelectorAll('[data-open-sources]').forEach(button => button.addEventListener('click', () => { modalReturnFocus = button; dialog.showModal(); }));
    $('close-sources').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
    dialog.addEventListener('close', () => modalReturnFocus?.focus());
    document.addEventListener('keydown', event => {
      if (event.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName || '') && !dialog.open) {
        event.preventDefault(); if (window.innerWidth <= 720) { $('filters').classList.add('mobile-open'); $('mobile-filters').setAttribute('aria-expanded','true'); }
        $('search').focus();
      }
    });
  }

  function updateSummary() {
    const candidates=records.filter(r=>r.status?.accepts_proposals===true).sort((a,b)=>(a.prazo || '9999').localeCompare(b.prazo || '9999'));
    const featured=candidates[0] || records.find(r=>r.id===featuredId) || records[0];
    if(featured){featuredId=featured.id;document.querySelector('.featured-copy .eyebrow').textContent='DESTAQUE DO ACERVO';document.querySelector('.featured-copy h2').textContent=`${featured.municipio} · ${shortCategory(featured.categoria)}`;document.querySelector('.featured-deadline strong').textContent=formatTime(featured.prazo);}
    $('footer-counts').textContent=`${records.filter(r=>r.tipo==='Edital').length} editais · ${records.filter(r=>r.tipo==='Contratação direta / aviso').length} avisos/contratações diretas · ${records.filter(r=>r.status?.accepts_proposals===true).length} com prazo vigente`;
    $('footer-cities').textContent=`${new Set(records.map(r=>r.municipio)).size} cidades conectadas`;
    $('summary-period').textContent=`Acervo atualizado: ${checkedTime(snapshot.updated_at)}`;
  }
  let refreshing=null;
  function refresh(){return refreshing ||= window.AtlasAPI.request('/api/records').then(data=>{snapshot=data;records.splice(0,records.length,...data.records);byId.clear();for(const record of records)byId.set(record.id,record);populateFilters();updateSummary();if(state.selected && !byId.has(state.selected))state.selected=null;update();}).finally(()=>{refreshing=null;});}
  async function openRecord(id){await refresh();const record=byId.get(id);if(!record)return;Object.assign(state,{region:'',city:'',category:'',status:'',year:'',search:'',onlyEditals:record.tipo==='Edital',onlyPDFs:false,context:null});setView('map');selectRecord(id);update();$('explorar').scrollIntoView({behavior:'smooth'});}
  setupFilters(); setupNavigation(); setupGraphInteraction(); setupRanking();updateSummary();update();
  window.ATLAS_APP = { getState:() => ({ ...state, count:visible.length }), reset, setView,refresh,openRecord };
  window.AtlasAPI.connect();window.dispatchEvent(new Event('atlas:ready'));
})().catch(error=>{if(location.protocol==='file:')document.body.innerHTML='<p class="noscript-message">Abra o Atlas pelo servidor para acessar o acervo compartilhado.</p>';else if(!/Entre no Atlas/.test(error.message))window.AtlasSystem?.toast(error.message);});
