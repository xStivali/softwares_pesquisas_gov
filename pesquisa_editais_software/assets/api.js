(() => {
  let session=null,initialization=null,stream=null,live=false,poll=null;
  async function request(url,options={}) {
    const headers=new Headers(options.headers || {}),method=(options.method || 'GET').toUpperCase();
    if(!['GET','HEAD'].includes(method) && session)headers.set('X-CSRF-Token',session.csrf);
    let body=options.body;
    if(body && !(body instanceof FormData) && typeof body!=='string'){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    const response=await fetch(url,{...options,method,headers,body,credentials:'same-origin'});
    let data;try{data=await response.json();}catch{data={};}
    if(response.status===401 && !url.endsWith('/login')){location.replace('/login');throw new Error('Entre no Atlas para continuar.');}
    if(!response.ok){const error=new Error(data.error || 'Não foi possível concluir a operação.');error.status=response.status;error.code=data.code;throw error;}
    return data;
  }
  function initialize(){return initialization ||= request('/api/auth/session').then(data=>{session=data;return data;});}
  function connect(){if(stream)return;stream=new EventSource('/api/events');let timer;
    const refresh=()=>{clearTimeout(timer);timer=setTimeout(()=>window.ATLAS_APP?.refresh().catch(error=>window.AtlasSystem?.toast(error.message)),150);};
    stream.addEventListener('ready',()=>{live=true;clearInterval(poll);refresh();});
    // Sem eventos ao vivo (ex.: na Vercel o servidor responde 204): consulta o acervo a cada 30 s.
    stream.addEventListener('error',()=>{if(stream.readyState!==EventSource.CLOSED)return;live=false;clearInterval(poll);poll=setInterval(()=>{if(document.hidden)return;refresh();window.AtlasSystem?.refreshUploads();window.AtlasSystem?.refreshSources();},30000);});stream.addEventListener('acervo',refresh);
    stream.addEventListener('uploads',()=>window.AtlasSystem?.refreshUploads());stream.addEventListener('sync',()=>window.AtlasSystem?.refreshSources());
    stream.addEventListener('auth',()=>location.replace('/login'));
  }
  async function logout(){await request('/api/auth/logout',{method:'POST',body:{}});stream?.close();location.replace('/login');}
  window.AtlasAPI={request,initialize,connect,logout,getSession:()=>session,isLive:()=>live};
})();
