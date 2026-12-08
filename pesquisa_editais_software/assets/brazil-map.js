(() => {
  'use strict';
  const NS='http://www.w3.org/2000/svg';
  const element=(tag,attrs={},text)=>{const node=document.createElementNS(NS,tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);if(text!=null)node.textContent=text;return node;};
  const project=([lon,lat])=>[lon,-Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))*180/Math.PI];
  const bounds=points=>points.reduce((b,[x,y])=>[Math.min(b[0],x),Math.min(b[1],y),Math.max(b[2],x),Math.max(b[3],y)],[Infinity,Infinity,-Infinity,-Infinity]);
  const overlap=(a,b)=>a[0]<b[2] && a[2]>b[0] && a[1]<b[3] && a[3]>b[1];
  const ringsOf=feature=>(feature.geometry.type==='Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates).flat().map(ring=>ring.map(project));
  const pathOf=feature=>ringsOf(feature).map(ring=>ring.map(([x,y],i)=>(i?'L':'M')+x.toFixed(4)+','+y.toFixed(4)).join('')+'Z').join('');

  class BrazilMap {
    constructor({data,onCity,onState,onMode,categoryName}) {
      Object.assign(this,{data,onCity,onState,onMode,categoryName});
      this.svg=document.getElementById('graph');this.container=document.getElementById('graph-container');this.tip=document.getElementById('graph-tooltip');
      this.records=[];this.cities=[];this.camera={x:0,y:0,scale:1};this.width=0;this.height=0;this.selection=null;this.signature='';this.showLabels=true;this.drag=null;this.suppressUntil=0;
      this.world=element('g',{id:'graph-world'});this.statesLayer=element('g',{class:'brazil-states'});this.stateLabels=element('g',{class:'brazil-state-labels'});
      this.graticule=element('g',{class:'map-graticule'});this.neighborsLayer=element('g');this.municipalLayer=element('g');this.world.append(this.graticule,this.neighborsLayer,this.statesLayer,this.municipalLayer);
      this.markers=element('g',{id:'map-markers'});this.svg.replaceChildren(this.world,this.stateLabels,this.markers);
      for(let lon=-85;lon<=-25;lon+=10){const points=[];for(let lat=-55;lat<=12;lat+=2)points.push(project([lon,lat]));this.graticule.append(element('path',{d:points.map(([x,y],i)=>(i?'L':'M')+x+','+y).join('')}));}
      for(let lat=-50;lat<=10;lat+=10){const a=project([-85,lat]),b=project([-25,lat]);this.graticule.append(element('path',{d:`M${a[0]},${a[1]}L${b[0]},${b[1]}`}));}
      for(const feature of data.neighbors?.features || [])this.neighborsLayer.append(element('path',{d:pathOf(feature),class:'brazil-neighbor'}));
      this.municipalities=(data.municipalities?.features || []).map(feature=>{
        const path=element('path',{d:pathOf(feature),class:'municipal-outline','data-municipality':feature.properties.code});this.municipalLayer.append(path);
        path.addEventListener('click',()=>{const city=this.cities.find(c=>c.code===feature.properties.code);if(city && Date.now()>this.suppressUntil)this.onCity(city);});
        path.addEventListener('pointerenter',event=>{const city=this.cities.find(c=>c.code===feature.properties.code);if(city)this.tooltip(`${city.name} · ${city.uf}`,`${city.records.length} registros · clique para explorar`,event);});path.addEventListener('pointermove',event=>this.moveTooltip(event));path.addEventListener('pointerleave',()=>this.hideTooltip());
        return {...feature.properties,path};
      });
      this.container.insertAdjacentHTML('beforeend','<div class="map-north" aria-hidden="true"><span>N</span><svg viewBox="0 0 20 30"><path d="M10 2L18 26L10 21L2 26Z"/></svg></div><aside class="map-overview" aria-label="Resumo do mapa"><span class="eyebrow">NESTE FILTRO</span><strong id="map-overview-count"></strong><p id="map-overview-summary"></p><p id="map-overview-open"></p><button id="map-overview-zoom" type="button">Explorar região <span aria-hidden="true">↗</span></button></aside><div class="map-distance" title="Escala aproximada no centro do mapa"><span id="map-distance-value"></span><div class="map-distance-line" id="map-distance-line"></div></div>');
      this.overview=this.container.querySelector('.map-overview');document.getElementById('map-overview-zoom').addEventListener('click',()=>this.onMode('region'));
      this.states=data.states.features.map(feature=>{
        const polygons=feature.geometry.type==='Polygon' ? [feature.geometry.coordinates] : feature.geometry.coordinates;
        const rings=polygons.flat().map(ring=>ring.map(project));
        const box=bounds(rings.flat()),path=element('path',{d:rings.map(ring=>ring.map(([x,y],i)=>(i?'L':'M')+x.toFixed(4)+','+y.toFixed(4)).join('')+'Z').join(''),class:'brazil-state','data-uf':feature.properties.uf,'fill-rule':'evenodd',role:'button',tabindex:'0'});
        const state={...feature.properties,box,path};this.statesLayer.append(path);
        path.addEventListener('click',()=>{if(Date.now()>this.suppressUntil && this.stateCount(state.uf))this.onState(state.uf);});
        path.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();if(this.stateCount(state.uf))this.onState(state.uf);}});
        path.addEventListener('pointerenter',event=>this.tooltip(state.name,`${this.stateCount(state.uf)} registros neste filtro`,event));
        path.addEventListener('pointermove',event=>this.moveTooltip(event));path.addEventListener('pointerleave',()=>this.hideTooltip());
        return state;
      });
      this.countryBounds=bounds(this.states.flatMap(s=>[[s.box[0],s.box[1]],[s.box[2],s.box[3]]]));
      this.bind();
      this.observer=new ResizeObserver(()=>{const rect=this.container.getBoundingClientRect();if(rect.width>0 && (Math.abs(rect.width-this.width)>2 || Math.abs(rect.height-this.height)>2))this.resize();});this.observer.observe(this.container);
    }
    stateCount(uf){return this.records.filter(record=>record.uf===uf).length;}
    update(records,{mode='brazil',region='',city='',selected=null}={}) {
      this.records=records;this.selection=selected;
      const grouped=new Map();for(const record of records){const code=String(record.codigo_ibge || '');const key=code || record.uf+':'+record.municipio;let item=grouped.get(key);if(!item){const coordinate=this.data.cities[code];item={code,key,name:record.municipio,uf:record.uf,records:[],coordinate,point:coordinate ? project([coordinate[1],coordinate[0]]) : null};grouped.set(key,item);}item.records.push(record);}
      this.cities=[...grouped.values()].sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
      this.mode=mode;this.region=region;this.city=city;
      const signature=[mode,region,city,...this.cities.map(c=>c.key)].join('|');const changed=signature!==this.signature;this.signature=signature;
      const maxCount=Math.max(1,...this.states.map(state=>this.stateCount(state.uf)));
      for(const state of this.states){const count=this.stateCount(state.uf);state.path.classList.toggle('has-records',count>0);state.path.classList.toggle('is-selected',region===state.uf);state.path.setAttribute('aria-label',`${state.name}: ${count} registros`);state.path.setAttribute('aria-disabled',String(!count));state.path.style.fill=count ? `hsl(89 27% ${92-Math.sqrt(count/maxCount)*12}%)` : '#f7f9f3';}
      for(const territory of this.municipalities){const active=this.cities.some(city=>city.code===territory.code);territory.path.classList.toggle('has-records',active);territory.path.style.fill=active ? (this.city===territory.name ? '#d9e8c4b8' : '#edf3e5aa') : 'transparent';}
      document.getElementById('map-overview-count').textContent=`${this.cities.length} ${this.cities.length===1?'cidade':'cidades'}`;
      document.getElementById('map-overview-summary').textContent=`${records.length} ${records.every(r=>r.tipo==='Edital')?'editais':'registros'} · ${new Set(records.flatMap(r=>r.categorias || [r.categoria])).size} tipos de software`;
      const open=records.filter(record=>record.status?.accepts_proposals===true).length;document.getElementById('map-overview-open').textContent=open ? `${open} com recebimento previsto ou confirmado` : 'Sem prazo vigente confirmado neste filtro';
      this.resize(false);if(changed || !this.fitted)this.fit(mode);else this.draw();
      this.renderCityDirectory();
    }
    resize(fit=true) {
      const rect=this.container.getBoundingClientRect();if(!rect.width || !rect.height)return;
      this.width=rect.width;this.height=rect.height;this.svg.setAttribute('viewBox',`0 0 ${this.width} ${this.height}`);
      this.baseScale=Math.min((this.width-48)/(this.countryBounds[2]-this.countryBounds[0]),(this.height-80)/(this.countryBounds[3]-this.countryBounds[1]));
      if(fit)this.fit(this.mode || 'brazil');
    }
    fit(mode) {
      if(!this.width)return;
      let box=this.countryBounds;
      if(mode==='region') {
        const points=this.cities.filter(c=>c.point).map(c=>c.point);
        if(points.length){box=bounds(points);const dx=Math.max(.65,box[2]-box[0]),dy=Math.max(.65,box[3]-box[1]);const cx=(box[0]+box[2])/2,cy=(box[1]+box[3])/2;box=[cx-dx*.7,cy-dy*.7,cx+dx*.7,cy+dy*.7];}
        else if(this.region)box=this.states.find(s=>s.uf===this.region)?.box || box;
      }
      this.fitBounds(box);this.fitted=true;
    }
    fitBounds(box) {
      const scale=Math.min((this.width-100)/Math.max(.3,box[2]-box[0]),(this.height-130)/Math.max(.3,box[3]-box[1]));
      this.camera={scale:Math.max(this.baseScale*.8,Math.min(this.baseScale*90,scale)),x:0,y:0};
      this.camera.x=this.width/2-(box[0]+box[2])/2*this.camera.scale;this.camera.y=(this.height-24)/2-(box[1]+box[3])/2*this.camera.scale;
      this.draw();
    }
    screen([x,y]){return [x*this.camera.scale+this.camera.x,y*this.camera.scale+this.camera.y];}
    clusters() {
      const points=this.cities.filter(c=>c.point).map(city=>({...city,screen:this.screen(city.point)})).filter(c=>c.screen[0]>-30 && c.screen[0]<this.width+30 && c.screen[1]>-30 && c.screen[1]<this.height+30);
      const parents=points.map((_,index)=>index);const find=index=>parents[index]===index ? index : (parents[index]=find(parents[index]));
      for(let a=0;a<points.length;a++)for(let b=a+1;b<points.length;b++)if(Math.hypot(points[a].screen[0]-points[b].screen[0],points[a].screen[1]-points[b].screen[1])<32)parents[find(b)]=find(a);
      const groups=new Map();points.forEach((city,index)=>{const key=find(index);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(city);});
      return [...groups.values()].map(cities=>({cities,x:cities.reduce((s,c)=>s+c.screen[0],0)/cities.length,y:cities.reduce((s,c)=>s+c.screen[1],0)/cities.length,records:cities.flatMap(c=>c.records)}));
    }
    draw() {
      this.world.setAttribute('transform',`translate(${this.camera.x},${this.camera.y}) scale(${this.camera.scale})`);
      this.stateLabels.replaceChildren();const occupied=[];
      const rect=this.container.getBoundingClientRect(),overview=this.overview.getBoundingClientRect();occupied.push([overview.left-rect.left-5,overview.top-rect.top-5,overview.right-rect.left+5,overview.bottom-rect.top+5]);
      if(this.camera.scale<this.baseScale*5){const names=[['PERU',[-75,-10]],['BOLÍVIA',[-64,-18]],['ARGENTINA',[-64,-32]],['PARAGUAI',[-58,-23]],['URUGUAI',[-56,-33]],['COLÔMBIA',[-73,6]],['VENEZUELA',[-66,7]],['GUIANA',[-58,5]],['SURINAME',[-56,4]]];for(const [name,point] of names){const [x,y]=this.screen(project(point));if(x<35 || x>this.width-40 || y<45 || y>this.height-45)continue;const box=[x-name.length*3.5,y-10,x+name.length*3.5,y+8];if(occupied.some(b=>overlap(box,b)))continue;this.stateLabels.append(element('text',{x,y,class:'map-country-label','text-anchor':'middle'},name));occupied.push(box);}}
      if(this.camera.scale<this.baseScale*5)for(const state of [...this.states].sort((a,b)=>this.stateCount(b.uf)-this.stateCount(a.uf))) {
        const count=this.stateCount(state.uf),[x,y]=this.screen([(state.box[0]+state.box[2])/2,(state.box[1]+state.box[3])/2]);const box=[x-(count?31:11),y-11,x+(count?31:11),y+(count?20:8)];if(x<20 || y<25 || x>this.width-20 || y>this.height-45 || occupied.some(b=>overlap(b,box)))continue;
        this.stateLabels.append(element('text',{x,y,class:'state-code'+(count?' active':''),'text-anchor':'middle'},state.uf));if(count)this.stateLabels.append(element('text',{x,y:y+13,class:'state-record-count','text-anchor':'middle'},count+' reg.'));occupied.push(box);
      }
      this.markers.replaceChildren();const groups=this.clusters();const labels=[];
      for(const group of groups) {
        const cluster=group.cities.length>1,city=group.cities[0],selected=group.records.some(record=>record.id===this.selection);
        const marker=element('g',{class:`city-marker ${cluster?'is-cluster':''} ${selected?'is-selected':''} ${group.records.some(r=>r.status?.accepts_proposals===true)?'has-open':''}`,'data-kind':cluster?'cluster':'city','data-city':cluster?'':city.name,'data-code':cluster?'':city.code,'data-lat':cluster?'':city.coordinate[0],'data-lon':cluster?'':city.coordinate[1],transform:`translate(${group.x},${group.y})`,role:'button',tabindex:'0','aria-label':cluster ? `${group.cities.length} cidades, ${group.records.length} registros. Aproximar.` : `${city.name}, ${city.uf}: ${city.records.length} registros. Ver editais.`});
        marker.append(element('circle',{r:cluster?30:20,class:'pin-hit'}),element('circle',{r:cluster?26:12,class:'pin-halo'}),element('circle',{r:cluster?20:6,class:'pin-dot'}));
        if(cluster)marker.append(element('text',{class:'cluster-count','text-anchor':'middle',y:6},group.cities.length));
        this.markers.append(marker);labels.push({group,marker,cluster});
        const activate=()=>{if(Date.now()<this.suppressUntil)return;if(cluster){this.mode='region';this.signature=['region',this.region,this.city,...this.cities.map(c=>c.key)].join('|');this.onMode('region',false);this.fitBounds(bounds(group.cities.map(c=>c.point)));}else this.onCity(city);};
        marker.addEventListener('click',activate);marker.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();activate();}});
        const show=event=>this.tooltip(cluster ? `${group.cities.length} cidades próximas` : `${city.name} · ${city.uf}`,cluster ? `${group.records.length} registros · clique para aproximar` : `${city.records.length} registros · ${new Set(city.records.flatMap(r=>r.categorias || [r.categoria])).size} tipos de software`,event);
        marker.addEventListener('pointerenter',show);marker.addEventListener('pointermove',event=>this.moveTooltip(event));marker.addEventListener('pointerleave',()=>this.hideTooltip());
      }
      if(this.showLabels)for(const {group,marker,cluster} of labels.sort((a,b)=>b.group.records.length-a.group.records.length)) {
        const name=cluster ? `${group.cities.length} cidades · ${group.records.length} registros` : group.cities[0].name+' · '+group.records.length;
        const text=element('text',{class:'city-label'},name);marker.append(text);const w=text.getComputedTextLength(),h=15,r=cluster?35:19;
        const candidates=[[r,4,'start'],[-r,4,'end'],[r,-15,'start'],[-r,-15,'end'],[r,24,'start'],[-r,24,'end'],[0,-r-7,'middle'],[0,r+17,'middle']];
        let best=null;for(const [dx,dy,anchor] of candidates){const left=group.x+dx-(anchor==='end'?w:anchor==='middle'?w/2:0),top=group.y+dy-h;const box=[left-3,top-3,left+w+3,top+h+5];const intersections=occupied.filter(other=>overlap(box,other)).length;const score=intersections*1000+Math.max(0,8-box[0])*100+Math.max(0,box[2]-this.width+8)*100+Math.max(0,12-box[1])*100+Math.max(0,box[3]-this.height+55)*100+Math.abs(dy);if(!best || score<best.score)best={dx,dy,anchor,box,score};}
        text.setAttribute('x',best.dx);text.setAttribute('y',best.dy);text.setAttribute('text-anchor',best.anchor);occupied.push(best.box);
        const left=best.dx-(best.anchor==='end'?w:best.anchor==='middle'?w/2:0);marker.insertBefore(element('rect',{class:'city-label-backdrop',x:left-6,y:best.dy-h-3,width:w+12,height:h+9,rx:5}),text);
      }
      document.getElementById('map-scale').textContent=`${this.cities.filter(c=>c.point).length} cidades no mapa${this.cities.some(c=>!c.point)?` · ${this.cities.filter(c=>!c.point).length} sem coordenadas`:''}`;
      const regional=this.camera.scale>this.baseScale*5;this.container.classList.toggle('region-view',regional);
      this.municipalLayer.style.display=regional?'':'none';
      document.getElementById('map-scope').textContent=regional ? 'VISTA REGIONAL · '+[...new Set(this.records.map(r=>r.uf))].sort().join(' / ') : 'BRASIL';
      const centerY=(this.height/2-this.camera.y)/this.camera.scale,latitude=(2*Math.atan(Math.exp(-centerY*Math.PI/180))-Math.PI/2),kilometersPerPixel=111.32*Math.cos(latitude)/this.camera.scale,target=85*kilometersPerPixel;
      const steps=[.1,.2,.5,1,2,5,10,20,50,100,200,500,1000,2000],distance=steps.filter(value=>value<=target).at(-1) || .1;document.getElementById('map-distance-value').textContent=distance<1 ? `${distance*1000} m` : `${distance} km`;document.getElementById('map-distance-line').style.width=Math.max(20,distance/kilometersPerPixel)+'px';
    }
    focus(recordId){this.selection=recordId;this.draw();}
    renderCityDirectory() {
      const container=document.getElementById('map-city-directory');container.replaceChildren();
      for(const city of this.cities){const button=document.createElement('button');button.type='button';button.className='map-city-button';button.dataset.city=city.name;button.classList.toggle('active',this.city===city.name && (!this.region || this.region===city.uf));const name=document.createElement('span');name.textContent=city.name+' · '+city.uf;const count=document.createElement('b');count.textContent=city.records.length;button.append(name,count);button.addEventListener('click',()=>this.onCity(city));container.append(button);}
    }
    tooltip(title,description,event){if(this.drag)return;const strong=document.createElement('strong'),small=document.createElement('small');strong.textContent=title;small.textContent=description;this.tip.replaceChildren(strong,small);this.tip.hidden=false;this.moveTooltip(event);}
    moveTooltip(event){const rect=this.container.getBoundingClientRect();this.tip.style.left=`${Math.max(8,Math.min(this.width-this.tip.offsetWidth-8,event.clientX-rect.left+16))}px`;this.tip.style.top=`${Math.max(8,Math.min(this.height-this.tip.offsetHeight-8,event.clientY-rect.top+16))}px`;}
    hideTooltip(){this.tip.hidden=true;}
    zoom(factor,point=[this.width/2,this.height/2]){const scale=Math.max(this.baseScale*.8,Math.min(this.baseScale*90,this.camera.scale*factor));const ratio=scale/this.camera.scale;this.camera={x:point[0]-(point[0]-this.camera.x)*ratio,y:point[1]-(point[1]-this.camera.y)*ratio,scale};this.hideTooltip();this.draw();}
    bind() {
      this.svg.addEventListener('wheel',event=>{event.preventDefault();const rect=this.svg.getBoundingClientRect();this.zoom(Math.exp(-event.deltaY*.0015),[event.clientX-rect.left,event.clientY-rect.top]);},{passive:false});
      this.svg.addEventListener('pointerdown',event=>{if(event.button!==0)return;this.drag={id:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,moved:false};this.container.classList.add('dragging');this.hideTooltip();});
      this.svg.addEventListener('pointermove',event=>{const drag=this.drag;if(!drag || drag.id!==event.pointerId)return;drag.moved ||= Math.hypot(event.clientX-drag.startX,event.clientY-drag.startY)>5;if(drag.moved){if(!this.svg.hasPointerCapture(event.pointerId))this.svg.setPointerCapture(event.pointerId);this.camera.x+=event.clientX-drag.x;this.camera.y+=event.clientY-drag.y;this.draw();}drag.x=event.clientX;drag.y=event.clientY;});
      const end=event=>{if(this.drag?.id!==event.pointerId)return;if(this.drag.moved)this.suppressUntil=Date.now()+200;this.drag=null;this.container.classList.remove('dragging');if(this.svg.hasPointerCapture(event.pointerId))this.svg.releasePointerCapture(event.pointerId);};
      this.svg.addEventListener('pointerup',end);this.svg.addEventListener('pointercancel',end);
      document.getElementById('zoom-in').addEventListener('click',()=>this.zoom(1.5));document.getElementById('zoom-out').addEventListener('click',()=>this.zoom(1/1.5));document.getElementById('zoom-fit').addEventListener('click',()=>this.onMode('brazil'));
      document.getElementById('show-labels').addEventListener('click',event=>{this.showLabels=!this.showLabels;event.currentTarget.textContent=this.showLabels?'Ocultar cidades':'Mostrar cidades';event.currentTarget.setAttribute('aria-pressed',String(this.showLabels));this.draw();});
    }
  }
  window.AtlasBrazilMap=BrazilMap;
})();
