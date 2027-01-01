import {vaultSession} from './vault-session.js';
import {b64,seal,vaultContext} from './account-crypto.js';
import {canManageAccount,manageCurrentAccount,lockAccount,getIdleTimeout,setIdleTimeout} from './account-actions.js';
function downloadRecovery(descriptor,recoveryKey){const url=URL.createObjectURL(new Blob([JSON.stringify({format:'guanlan-recovery-1',descriptor,recoveryKey})],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=`guanlan-${descriptor.username}-recovery.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export function mountAccountSettings(container){const current=vaultSession();container.innerHTML=`<p class="settings-hint">当前账户：<b id="current-account-name"></b>。绘图、笔记、设置和后端凭据按账户隔离并加密保存。</p><label class="settings-form">无操作自动锁定<select id="account-idle-timeout"><option value="5">5 分钟</option><option value="15">15 分钟（默认）</option><option value="30">30 分钟</option><option value="60">60 分钟</option><option value="0">永不（仅手动锁定）</option></select></label><p class="settings-hint">按当前账户保存，立即生效。行情更新和后台同步不会延长时间；选择永不后，仍可手动锁定。</p><div class="utility-actions"><button class="secondary-button" id="account-lock-now">锁定 / 切换用户</button><button class="secondary-button" id="account-export-recovery">下载恢复文件</button></div><form class="settings-form" id="additional-account"><h3>添加用户</h3><label>用户名<input name="username" autocomplete="off" minlength="3" maxlength="64" required></label><label>密码<input name="password" type="password" autocomplete="new-password" minlength="14" maxlength="256" required></label><label>确认密码<input name="confirmation" type="password" autocomplete="new-password" required></label><button class="primary-button" type="submit">创建独立账户</button></form><p role="status" id="account-settings-status"></p>`;
 const $=s=>container.querySelector(s),status=$('#account-settings-status');$('#current-account-name').textContent=current.descriptor.username;
 const idle=$('#account-idle-timeout');idle.value=String(getIdleTimeout());idle.onchange=async()=>{idle.disabled=true;try{await setIdleTimeout(Number(idle.value));status.textContent='自动锁定设置已保存';}catch(e){idle.value=String(getIdleTimeout());status.textContent=e.message;}finally{idle.disabled=false;}};
 if(canManageAccount()){
   const region=document.createElement('div');
   region.id='account-security';
   region.innerHTML=`<form class="settings-form" id="change-password"><h3>修改密码</h3>
   <label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required></label>
   <label>新密码（14–256 个字符）<input name="newPassword" type="password" autocomplete="new-password" minlength="14" maxlength="256" required></label>
   <label>确认新密码<input name="confirmation" type="password" autocomplete="new-password" required></label>
   <p class="settings-hint">改密后所有在线会话失效，请保存新的恢复文件。单独导出的旧绘图文件仍需原密码解锁。</p>
   <button type="submit" class="primary-button">修改密码并重新登录</button><output role="status"></output></form>
   <details style="margin-top:18px"><summary style="color:var(--down,#d75154);cursor:pointer">删除当前用户</summary>
   <form id="delete-account" class="settings-form"><p>将永久删除当前用户的服务器资料、行情采集、绘图、设置和绑定信息。其他设备的离线副本、外部备份不受影响。</p>
   <label>输入当前用户名确认<input name="confirmUsername" autocomplete="off" required></label>
   <label>当前密码<input type="password" name="currentPassword" autocomplete="current-password" required></label>
   <label><input type="checkbox" required> 我理解删除后无法撤销</label>
   <button type="submit" class="secondary-button" style="color:#dc5353">永久删除当前用户</button><output role="status"></output></form></details>`;
   container.append(region);
   const buttons=region.querySelectorAll('button');
   for(const form of region.querySelectorAll('form'))form.onsubmit=async e=>{
     e.preventDefault();
     const out=form.querySelector('output'),input=Object.fromEntries(new FormData(form));
     const remove=form.id==='delete-account';
     if(remove && input.confirmUsername!==current.descriptor.username){out.textContent='用户名不匹配';return;}
     if(!remove && input.newPassword!==input.confirmation){out.textContent='两次输入的密码不一致';return;}
     for(const b of buttons)b.disabled=true;
     out.textContent='正在核对账户…';
     try{delete input.confirmation;await manageCurrentAccount(remove?'delete':'change-password',input);}
     catch(error){out.textContent=error.message;}
     finally{form.reset();for(const b of buttons)b.disabled=false;}
   };
 }
 $('#account-lock-now').onclick=()=>void lockAccount();
 $('#account-export-recovery').onclick=async()=>{try{const key=crypto.getRandomValues(new Uint8Array(32)),descriptor={...current.descriptor,recovery:await seal(key,{master:b64(current.master)},vaultContext(current.descriptor.id,'recovery'))};downloadRecovery(descriptor,b64(key));key.fill(0);status.textContent='恢复文件包含解密密钥，请妥善保存。';}catch(e){status.textContent=e.message;}};
 $('#additional-account').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button'),input=new FormData(form);button.disabled=true;try{if(input.get('password')!==input.get('confirmation'))throw Error('两次输入的密码不一致');const response=await fetch(canManageAccount()?'/api/accounts/add':'/api/accounts/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:input.get('username'),password:input.get('password')})}),value=await response.json();if(!response.ok||!value.ok)throw Error(value.error?.message||'创建失败');downloadRecovery(value.descriptor,value.recoveryKey);await fetch('/api/accounts/lock',{method:'POST',headers:{'Content-Type':'application/json','X-Guanlan-Session':value.token},body:'{}'});form.reset();status.textContent='账户已创建，恢复文件已下载。锁定当前工作台后可登录新账户。';}catch(e){status.textContent=e.message;}finally{button.disabled=false;}};
}
