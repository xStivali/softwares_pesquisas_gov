import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { makeServer, root } from './server.mjs';
import { identifiedPDF,ambiguousPDF } from './test/fixtures.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(callback,timeout=20000) {
  const started = Date.now();
  while (Date.now()-started < timeout) { const value = await callback().catch(() => null); if (value) return value; await pause(120); }
  throw new Error('Tempo esgotado aguardando o navegador.');
}
const preview = path.join(root,'.preview');
await fs.mkdir(preview,{ recursive:true });
const profile = await fs.mkdtemp(path.join(preview,'chrome-system-'));
await fs.mkdir(profile,{ recursive:true });
try { await fs.unlink(path.join(profile,'DevToolsActivePort')); } catch {}
const dataDir=await fs.mkdtemp(path.join(preview,'browser-data-'));
const server = await makeServer({dataDir,adminUsername:'equipe-browser',adminPassword:'senha-browser-2026!',autoSync:false});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',[
  '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions',
  '--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'
],{ windowsHide:true, stdio:['ignore','ignore','pipe'] });
let browserError = '';
browser.stderr.on('data',data => { browserError += data.toString(); });
const exceptions = [];
let socket;
try {
  const portFile = await until(async () => fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8'));
  const debugPort = portFile.split(/\r?\n/)[0];
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
  const target = targets.find(t => t.type === 'page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { socket.addEventListener('open',resolve,{ once:true }); socket.addEventListener('error',reject,{ once:true }); });
  let sequence = 0; const pending = new Map();
  socket.addEventListener('message',event => {
    const result = JSON.parse(event.data);
    if (result.method === 'Runtime.exceptionThrown') exceptions.push(result.params.exceptionDetails);
    if (result.id && pending.has(result.id)) { const item = pending.get(result.id); pending.delete(result.id); result.error ? item.reject(new Error(JSON.stringify(result.error))) : item.resolve(result.result); }
  });
  function send(method,params={}) {
    const id = ++sequence;
    return new Promise((resolve,reject) => { pending.set(id,{ resolve,reject }); socket.send(JSON.stringify({ id,method,params })); });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate',{ expression, awaitPromise:true, returnByValue:true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + (result.exceptionDetails.exception?.description || ''));
    return result.result?.value;
  }
  async function click(id) { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); await pause(180); }
  const getState = () => evaluate('window.ATLAS_APP.getState()');
  async function screenshot(name,width=1600,maxHeight=1800){const metrics=await send('Page.getLayoutMetrics');const result=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width,height:Math.min(maxHeight,metrics.cssContentSize.height),scale:1}});await fs.writeFile(path.join(preview,name),Buffer.from(result.data,'base64'));}
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{ width:1600,height:1300,deviceScaleFactor:1,mobile:false });
  await send('Page.navigate',{ url:base+'/index.html' });
  await until(()=>evaluate('Boolean(document.getElementById("login-form"))'));
  await screenshot('login.png');
  await evaluate(`document.getElementById('username').value='equipe-browser';document.getElementById('password').value='senha-browser-2026!';document.getElementById('login-form').requestSubmit();`);
  await until(() => evaluate('Boolean(window.ATLAS_READY)')).catch(async error=>{const diagnostics=await evaluate('({toast:document.getElementById("toast")?.textContent,fontStatus:document.fonts.status,ready:window.ATLAS_READY})');await screenshot('failed.png');throw new Error(error.message+' '+JSON.stringify(diagnostics));});
  await pause(1600);
  await send('Emulation.setDeviceMetricsOverride',{width:1662,height:980,deviceScaleFactor:1,mobile:false});await pause(300);await screenshot('viewport.png',1662,980);await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1300,deviceScaleFactor:1,mobile:false});await pause(300);
  assert.equal((await getState()).count,38);
  assert.equal(await evaluate('document.querySelectorAll(".brazil-state").length'),27);
  assert.equal(await evaluate('document.querySelectorAll(".brazil-state.has-records").length'),2);
  assert.equal(await evaluate('document.querySelectorAll(".map-city-button").length'),9);
  assert.ok(await evaluate('document.querySelectorAll(".city-marker[data-kind=cluster]").length>0'));
  assert.match(await evaluate('document.getElementById("inspector-content").innerText'),/050\/2026/);
  // Ranking dos tipos de software, abaixo do mapa, calculado com os filtros atuais.
  assert.equal(await evaluate('document.getElementById("software-ranking").hidden'),true);
  await click('view-ranking');
  assert.equal((await getState()).view,'ranking');
  assert.equal(await evaluate('document.getElementById("view-ranking").getAttribute("aria-pressed")'),'true');
  assert.equal(await evaluate('document.getElementById("software-ranking").hidden || document.getElementById("map-view").hidden===false'),false);
  assert.equal(await evaluate('document.querySelectorAll("#ranking-list .ranking-row").length'),10);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#ranking-list .ranking-row")].slice(0,2).map(row=>[row.dataset.category,row.querySelector(".ranking-value").textContent])'),[['Gestão pública integrada / ERP / SIAFIC','12'],['Saúde pública / SAMU','5']]);
  await click('ranking-more');
  assert.equal(await evaluate('document.querySelectorAll("#ranking-list .ranking-row").length'),15);
  await click('ranking-more');
  await evaluate('document.querySelector("#ranking-list .ranking-row").click()');await pause(200);
  assert.equal((await getState()).category,'Gestão pública integrada / ERP / SIAFIC');assert.equal((await getState()).count,12);
  assert.equal(await evaluate('document.querySelector("#ranking-list .ranking-row").getAttribute("aria-pressed")'),'true');
  assert.equal(await evaluate('document.querySelectorAll("#ranking-list .ranking-row").length'),10);
  await evaluate('document.getElementById("software-ranking").scrollIntoView({block:"center",behavior:"instant"})');await pause(200);
  const rankingPoint=await evaluate(`(()=>{const rect=document.querySelectorAll('#ranking-list .ranking-bar')[1].getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};})()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...rankingPoint});await pause(150);
  assert.match(await evaluate('document.getElementById("ranking-tooltip").hidden ? "" : document.getElementById("ranking-tooltip").innerText'),/Saúde pública[\s\S]*5 editais/);
  const rankingBox=await evaluate(`(()=>{const rect=document.getElementById('software-ranking').getBoundingClientRect();return {x:0,y:rect.top+scrollY-20,width:1600,height:rect.height+40,scale:1};})()`);
  await fs.writeFile(path.join(preview,'ranking.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:rankingBox})).data,'base64'));
  await evaluate('document.querySelector("#ranking-list .ranking-row").click()');await pause(200);
  assert.equal((await getState()).category,'');assert.equal((await getState()).count,38);
  await click('view-map');assert.equal(await evaluate('document.getElementById("software-ranking").hidden'),true);
  await evaluate('window.scrollTo(0,0)');await pause(100);
  const metrics = await send('Page.getLayoutMetrics');
  const desktop = await send('Page.captureScreenshot',{ format:'png', captureBeyondViewport:true, clip:{ x:0,y:0,width:1600,height:Math.min(1800,metrics.cssContentSize.height),scale:1 } });
  await fs.writeFile(path.join(preview,'desktop.png'),Buffer.from(desktop.data,'base64'));

  await evaluate(`document.getElementById('graph').scrollIntoView({block:'center',behavior:'instant'})`);await pause(250);
  const clusterPoint=await evaluate(`(()=>{const rect=document.querySelector('.city-marker[data-kind=cluster] .pin-dot').getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};})()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...clusterPoint});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...clusterPoint,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...clusterPoint,button:'left',clickCount:1});await pause(250);
  assert.equal((await getState()).layout,'region');
  assert.equal(await evaluate('document.querySelectorAll(".city-marker[data-kind=city]").length'),9);
  assert.equal(await evaluate('document.querySelector(".city-marker[data-code=\\"3549102\\"]").getAttribute("data-lat")'),'-21.9707');
  await evaluate('window.scrollTo(0,0)');await screenshot('region.png');

  await evaluate('document.querySelector("[data-region=MG]").click()'); await pause(200);
  assert.equal((await getState()).count,13);
  await evaluate('document.querySelector("[data-region=SP]").click()'); await pause(200);
  assert.equal((await getState()).count,25);
  await click('reset-filters');

  // Clique real no nó da cidade, incluindo os eventos de captura do ponteiro.
  await evaluate('document.getElementById("graph").scrollIntoView({ block:"center" })'); await pause(300);
  const point = await evaluate(`(() => { const element = document.querySelector('.city-marker[data-code="3549102"]'); const dot = element.querySelector('.pin-dot').getBoundingClientRect(); return { x:dot.x+dot.width/2,y:dot.y+dot.height/2 }; })()`);
  await send('Input.dispatchMouseEvent',{ type:'mouseMoved',...point });
  await send('Input.dispatchMouseEvent',{ type:'mousePressed',...point,button:'left',clickCount:1 });
  await send('Input.dispatchMouseEvent',{ type:'mouseReleased',...point,button:'left',clickCount:1 }); await pause(300);
  assert.equal((await getState()).city,'São João da Boa Vista'); assert.equal((await getState()).count,9);

  await click('reset-filters');
  await evaluate(`const input=document.getElementById('search'); input.value='aguai'; input.dispatchEvent(new Event('input',{ bubbles:true }));`); await pause(350);
  assert.equal((await getState()).count,1);
  assert.equal(await evaluate('document.querySelector(".city-marker[data-kind=city]").dataset.city'),'Aguaí');
  await click('reset-filters'); await click('only-editals');
  assert.equal((await getState()).count,94);
  await click('only-pdfs'); assert.equal((await getState()).count,27);
  await click('view-list');
  assert.equal(await evaluate('document.getElementById("software-ranking").hidden'),true);
  assert.equal(await evaluate('document.querySelectorAll(".record-card").length'),27);
  await evaluate('window.scrollTo({top:0,behavior:"instant"})');await screenshot('list.png');
  await evaluate('document.querySelector(".record-card").click()'); await pause(100);
  assert.ok(await evaluate('Boolean(document.querySelector(".detail-actions a"))'));
  await click('reset-filters'); await click('view-map');
  await click('layout-type'); assert.equal((await getState()).layout,'region');
  const transform = await evaluate('document.getElementById("graph-world").getAttribute("transform")');
  await click('zoom-in'); assert.notEqual(await evaluate('document.getElementById("graph-world").getAttribute("transform")'),transform);
  await click('zoom-fit');
  assert.equal((await getState()).layout,'brazil');
  await evaluate(`document.querySelector('.brazil-state[data-uf="MG"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);assert.equal((await getState()).region,'MG');assert.equal((await getState()).count,13);await click('reset-filters');await click('zoom-fit');
  await click('show-labels');assert.equal(await evaluate('document.querySelectorAll(".city-label").length'),0);await click('show-labels');
  await evaluate('document.querySelector("[data-open-sources]").click()');
  assert.equal(await evaluate('document.getElementById("sources-dialog").open'),true);
  await send('Input.dispatchKeyEvent',{ type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27 });
  await send('Input.dispatchKeyEvent',{ type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27 }); await pause(150);
  assert.equal(await evaluate('document.getElementById("sources-dialog").open'),false);
  const documentResult=await evaluate(`(async()=>{const record=window.ATLAS_EDITAIS.find(r=>r.id==='54682836000142-1-000054/2026');const response=await fetch('/'+record.pdf_local);return {status:response.status,type:response.headers.get('content-type')};})()`);assert.equal(documentResult.status,200);assert.equal(documentResult.type,'application/pdf');
  assert.equal(await evaluate(`fetch('/src/Listagem_Editais_Software_Regiao_2021-2026.xlsx').then(r=>r.status)`),200);

  await click('view-uploads');assert.equal(await evaluate('document.getElementById("software-ranking").hidden'),true);
  const automaticFile=path.join(dataDir,'automatic.pdf');await fs.writeFile(automaticFile,identifiedPDF());
  const ambiguousFile=path.join(dataDir,'ambiguous.pdf');await fs.writeFile(ambiguousFile,ambiguousPDF());
  const dom=await send('DOM.getDocument');const input=await send('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'#upload-files'});
  await send('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[automaticFile]});
  await until(()=>evaluate('document.getElementById("upload-history").innerText.includes("Incluído no mapa")'),90000);
  await screenshot('uploads.png');
  await evaluate('document.querySelector("[data-open-record]").click()');await pause(250);
  assert.equal(await evaluate('window.ATLAS_EDITAIS.length'),95);
  assert.equal(await evaluate('document.querySelectorAll(".map-city-button").length'),10);
  await click('layout-type');
  const newCity=await evaluate(`(()=>{const pin=document.querySelector('.city-marker[data-city="Miguelópolis"]');return pin ? {lat:Number(pin.dataset.lat),lon:Number(pin.dataset.lon)} : null;})()`);assert.ok(newCity);assert.ok(newCity.lat>-21 && newCity.lon<-47);
  assert.match(await evaluate('document.getElementById("inspector-content").innerText'),/Miguelópolis/);
  assert.ok(await evaluate('window.ATLAS_EDITAIS.find(r=>r.municipio==="Miguelópolis").categorias.length>=2'));
  await click('view-uploads');await send('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[ambiguousFile]});
  await until(()=>evaluate('Boolean(document.querySelector("[data-review-upload]"))'),90000);
  await evaluate('document.querySelector("[data-review-upload]").click()');
  await until(()=>evaluate('document.getElementById("review-dialog").open'));
  await screenshot('review.png');
  await evaluate(`(()=>{const form=document.getElementById('review-form');form.elements.municipio.value='Aguaí';form.elements.uf.value='SP';form.elements.numero.value='Pregão revisado 1/2026';form.elements.objeto.value='Contratação de software de gestão de saúde com implantação e suporte.';form.elements.manual_status.value='suspenso';form.elements.participation_platform.value='BLL Compras';form.elements.participation_url.value='https://bllcompras.org.br';form.elements.participation_instructions.value='Cadastre a empresa e envie sua proposta na BLL.';form.requestSubmit();})()`);
  await until(()=>evaluate('!document.getElementById("review-dialog").open'));
  await until(()=>evaluate('window.ATLAS_EDITAIS.length===96'));
  assert.equal(await evaluate('window.ATLAS_EDITAIS.find(r=>r.numero==="Pregão revisado 1/2026").status.code'),'suspenso');
  await evaluate('window.AtlasSystem.openSources()');await until(()=>evaluate('document.getElementById("sync-dialog").open'));
  assert.match(await evaluate('document.getElementById("sync-dialog").innerText'),/PCI/);
  await screenshot('sources.png');
  await evaluate('document.getElementById("sync-dialog").close()');
  await click('view-map');

  await click('reset-filters'); await click('layout-city');
  await send('Emulation.setDeviceMetricsOverride',{ width:390,height:844,deviceScaleFactor:1,mobile:false });
  await evaluate('window.scrollTo(0,0);document.getElementById("toast").hidden=true'); await pause(1000);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),true);
  await click('mobile-filters'); assert.equal(await evaluate('document.getElementById("mobile-filters").getAttribute("aria-expanded")'),'true');
  await click('mobile-filters');
  const mobileMetrics = await send('Page.getLayoutMetrics');
  const mobile = await send('Page.captureScreenshot',{ format:'png',captureBeyondViewport:true,clip:{ x:0,y:0,width:390,height:Math.min(2400,mobileMetrics.cssContentSize.height),scale:1 } });
  await fs.writeFile(path.join(preview,'mobile.png'),Buffer.from(mobile.data,'base64'));
  await click('view-ranking');await evaluate('document.getElementById("software-ranking").scrollIntoView({block:"start",behavior:"instant"})');await pause(200);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),true);
  const mobileRanking=await evaluate(`(()=>{const rect=document.getElementById('software-ranking').getBoundingClientRect();return {x:0,y:rect.top+scrollY,width:390,height:rect.height,scale:1};})()`);
  assert.ok(mobileRanking.height>200);
  await fs.writeFile(path.join(preview,'ranking-mobile.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:mobileRanking})).data,'base64'));
  await click('logout');await until(()=>evaluate('Boolean(document.getElementById("login-form"))'));
  assert.equal(await evaluate('fetch("/api/records").then(r=>r.status)'),401);
  assert.deepEqual(exceptions,[]);
  console.log(JSON.stringify({ result:'OK', checks:['login compartilhado e logout','Brasil com 27 estados e 9 cidades iniciais','agrupamento nacional e aproximação por clique real','coordenadas de São João da Boa Vista','filtros e clique real na cidade','94 registros e 27 PDFs','lista e detalhes','zoom e rótulos de cidades','documentos protegidos','upload real reconhece cidade e módulos','nova cidade posicionada no mapa','revisão e situação','controles de atualização','mobile sem rolagem horizontal','aba de ranking de softwares'], screenshots:['.preview/desktop.png','.preview/region.png','.preview/mobile.png'] }));
} catch (error) { console.error(error); console.error(browserError.slice(-1500)); process.exitCode=1; }
finally { socket?.close(); browser.kill();await server.atlas.shutdown();for(const target of [dataDir,profile]){const resolved=path.resolve(target);assert.ok(resolved.startsWith(path.resolve(preview)+path.sep));await fs.rm(resolved,{recursive:true,force:true}).catch(()=>{});} }
