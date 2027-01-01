// /login is a network navigation even with the previous offline worker.
// Only an explicit update link may activate it before the workspace opens.
async function updateWebApp(){
 const panel=document.createElement('dialog');
 panel.style.cssText='max-width:min(360px,90vw);padding:24px;border:1px solid #354655;background:#131b24;color:#eef5f7;border-radius:16px;font:16px/1.6 system-ui';
 panel.innerHTML='<strong>观澜 · 更新网页</strong><p role="status">正在检查离线版本…</p><button type="button" hidden>重试</button>';
 document.body.append(panel);panel.showModal();panel.oncancel=e=>e.preventDefault();
 const label=panel.querySelector('p'),retry=panel.querySelector('button');
 retry.onclick=()=>location.reload();
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 async function sync(){
  if('serviceWorker' in navigator){
   const sw=navigator.serviceWorker;
   const reg=await sw.getRegistration('./');
   if(reg){
    await reg.update();
    for(let i=0;i<180;i++){
     if(reg.waiting){
      label.textContent='正在启用新版…';
      reg.waiting.postMessage({type:'ACTIVATE'});
     }
     if(!reg.installing&&!reg.waiting&&reg.active?.state==='activated'&&(!sw.controller||sw.controller===reg.active))break;
     await pause(200);
    }
   }
  }
  const file=await fetch('./mobile-ai-settings.js',{cache:'no-store'});
  if(!file.ok||!(await file.text()).includes('data-binding-panel'))throw Error('stale UI');
 }
 try{
  await Promise.race([sync(),pause(45000).then(()=>{throw Error('timeout')})]);
  label.textContent='已启用新版观澜，正在打开工作台…';
  await pause(650);location.replace('./');
 }catch{
  label.textContent='尚未确认新版。请检查网络，关闭其他观澜标签页后重试。无需删除网站数据。';
  retry.hidden=false;
 }
}
if(location.pathname==='/login'&&new URLSearchParams(location.search).get('update')==='ai')await updateWebApp();
else await import('./account-bootstrap.js');
