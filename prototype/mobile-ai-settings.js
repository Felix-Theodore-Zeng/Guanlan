import {installLocalization} from './locale-dom.js';
import {uiLanguage,translateText} from './i18n.js';
import {aiRequest,waitAIJob,AI_PANEL_STYLE} from './ai-client.js';
import {createRequestScope} from './request-scope.js';
export function mountMobileAISettings(container,{onSaved,onClose}={}){
 const root=container.shadowRoot||container.attachShadow({mode:'open'}),requests=createRequestScope();let settings,closed=false,timer,jobId,loginPending=false,modelGeneration=0;
 root.innerHTML=`<style>${AI_PANEL_STYLE}</style><section><h3>AI 连接</h3><label>调用方式<select data-provider><option value="chatgpt">ChatGPT 账户</option><option value="api">API · OpenAI / Gemini / DeepSeek / 第三方</option></select></label><div data-account><button data-login>Continue with ChatGPT</button><button data-logout>解绑 ChatGPT</button><button data-usage>管理订阅用量</button><p class="muted">授权在官方登录页面完成。允许使用 ChatGPT 订阅额度后，观澜直接调用模型。</p></div><div data-remote-login hidden style="overflow-wrap:anywhere">
 <a data-authorize target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline">打开 ChatGPT 官方授权页 ↗</a>
 <div data-manual hidden data-binding-panel style="padding:12px;border:1px solid var(--mint,#7bd9b6);border-radius:10px;margin:10px 0">
 <strong>手机手动绑定</strong>
 <p>在新标签页确认绑定。如果显示无法打开页面，请轻点地址栏，复制完整的 127.0.0.1 地址，回到本窗口粘贴。请在 10 分钟内完成。</p>
 <label>回调地址<input data-callback type="text" inputmode="url" placeholder="http://127.0.0.1:…/auth/callback?…" maxlength="16384" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" style="font-size:16px;min-width:0;width:100%;-webkit-text-security:disc"></label>
 <p class="muted">地址含一次性授权码，只能粘贴在你刚发起登录的观澜窗口。请勿分享或截图。</p>
 <button type="button" data-complete>完成绑定</button>
 </div>
 <details><summary>电脑使用 SSH 转发</summary><p>先建立转发，再打开授权页。绑定后可关闭转发。</p><pre data-tunnel></pre></details></div><p data-status class="status" role="status" aria-live="polite"></p><div data-api hidden><label>平台预设<select data-preset><option value="custom">自定义</option><option value="openai">OpenAI</option><option value="gemini">Gemini</option><option value="deepseek">DeepSeek</option></select></label><label>API 基础地址<input data-url type="url"></label><label>协议<select data-format><option value="responses">OpenAI Responses</option><option value="chat-completions">OpenAI 兼容 Chat Completions</option><option value="gemini">Gemini generateContent</option></select></label><label>API Key<input data-key type="password" autocomplete="new-password" placeholder="留空保留已保存密钥"></label><label><span><input type="checkbox" data-clear-key>清除已保存密钥</span></label><p data-key-state class="muted"></p></div><button data-models>读取模型列表</button><label>可用模型<select data-model-list><option value="">选择模型</option></select></label><label>模型 ID<input data-model></label><button type="button" data-agent-options style="width:100%">通用 Agent 设置 · 最大执行步数</button>
 <dialog data-agent-dialog aria-labelledby="agent-title" style="width:min(380px,92vw);max-height:86dvh;border:1px solid var(--line,#344454);background:var(--raised,#19232e);color:var(--text,#dfe7ee);padding:20px;border-radius:12px">
  <h3 id="agent-title">通用 Agent 设置</h3>
  <label>最大执行步数<input data-agent-limit type="number" inputmode="numeric" min="0" step="1" required value="0" aria-describedby="agent-explanation"></label>
  <p id="agent-explanation" class="muted">0 表示不设上限。每次模型分析计 1 步，一步可以搜索和打开多个网页。普通研究使用 1 步，区间研究按波段继续追查。</p>
  <p class="muted">达到上限、超时或手动取消时，保留已核验的标注。设置从下一次研究开始生效。</p>
  <p role="alert" data-agent-error style="color:var(--red,#e77c88)"></p>
  <div class="actions"><button type="button" class="primary" data-agent-apply>保存步数设置</button><button type="button" data-agent-back>返回</button></div>
 </dialog><label>普通研究超时（秒）<input data-timeout type="number" min="10" max="900"></label><label>区间研究超时（秒）<input data-range-timeout type="number" min="10" max="900"></label><div class="actions"><button data-save>保存</button><button data-test>真实调用测试</button><button data-cancel>取消操作</button><button data-close>关闭</button></div></section>`;
 const localization=installLocalization(root);
 const $=n=>root.querySelector(`[data-${n}]`),status=value=>{if(!closed)$('status').textContent=value;},request=(path,options={})=>requests.run(signal=>aiRequest(path,{...options,signal}));
 $('agent-options').addEventListener('click',()=>{
  if(!settings)return;
  $('agent-limit').value=String(settings.agentMaxSteps??0);
  $('agent-error').textContent='';
  $('agent-dialog').showModal();
  $('agent-limit').focus();
 });
 $('agent-back').addEventListener('click',()=>$('agent-dialog').close());
 $('agent-apply').addEventListener('click',async()=>{
  const raw=$('agent-limit').value.trim(),n=Number(raw);
  if(!raw||!Number.isSafeInteger(n)||n<0){$('agent-error').textContent='请输入 0 或正整数。';return;}
  $('agent-apply').disabled=true;
  try{
    const result=await request('/settings',{method:'PATCH',body:{agentMaxSteps:n}});
    if(closed)return;
    settings=result.settings;
    $('agent-dialog').close();
    status(n?'每次研究最多执行 '+n+' 步。':'已取消执行步数上限。');
  }catch(error){if(!closed)$('agent-error').textContent=error.message;}
  finally{if(!closed)$('agent-apply').disabled=false;}
 });
 let manual=null,attempt=0;
 if(globalThis.location?.protocol==='https:'&&!globalThis.GuanlanMobile&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
  root.querySelector('h3').textContent='AI 连接 · 网页绑定';
 }
 function clearRemote(){
  manual=null;$('callback').value='';$('authorize').removeAttribute?.('href');
  $('manual').hidden=true;$('remote-login').hidden=true;
 }
 function resetLogin(){++attempt;clearTimeout(timer);loginPending=false;clearRemote();}
 function show(){modelGeneration++;$('remote-login').hidden=true;const provider=$('provider').value;$('account').hidden=provider!=='chatgpt';$('api').hidden=provider!=='api';$('model').value=settings[provider].model||'';$('model-list').replaceChildren(new Option('选择模型',''));}
 async function save(){const provider=$('provider').value,patch={provider,timeoutSeconds:Number($('timeout').value),rangeTimeoutSeconds:Number($('range-timeout').value),[provider]:{model:$('model').value.trim()}};if(provider==='api')Object.assign(patch.api,{baseUrl:$('url').value,format:$('format').value,apiKey:$('key').value,clearKey:$('clear-key').checked});const value=await request('/settings',{method:'PATCH',body:patch});settings=value.settings;$('key').value='';$('clear-key').checked=false;await onSaved?.(settings);return settings;}
 const act=(name,fn)=>{$(name).onclick=async()=>{const button=$(name);button.disabled=true;try{await fn();}catch(e){status(e.message);}finally{if(!closed)button.disabled=false;}};};
 async function readModels(){const ticket=++modelGeneration,provider=$('provider').value,{models}=await request('/models/'+provider);if(closed||ticket!==modelGeneration||provider!==$('provider').value)return;const select=$('model-list');select.replaceChildren(new Option('选择模型',''));for(const model of models)select.add(new Option(model.name||model.id,model.id));select.value=models.some(m=>m.id===$('model').value)?$('model').value:'';status(`已读取 ${models.length} 个模型；真实调用测试尚未执行`);}
 async function loginPoll(ticket=attempt){
  if(closed||ticket!==attempt)return;
  if(manual&&document.hidden){timer=setTimeout(()=>loginPoll(ticket),1600);return;}
  try{const {login}=await request('/login/status');if(closed||ticket!==attempt)return;if(login.pending){timer=setTimeout(()=>loginPoll(ticket),1200);return;}loginPending=false;clearRemote();status(login.sharing?`已绑定 ${login.email||login.name}，已允许使用订阅额度`:login.connected?'身份已绑定，但未获得订阅调用权限':'尚未绑定');if(login.sharing)await readModels();}catch(e){if(closed||ticket!==attempt)return;
   if(manual&&Date.now()<manual.deadline&&(['AbortError','TimeoutError','TypeError'].includes(e.name)||document.hidden)){
    timer=setTimeout(()=>loginPoll(ticket),2400);return;
   }
   loginPending=false;clearRemote();status(e.message);}}
 act('login',async()=>{resetLogin();const ticket=attempt;const remote=!globalThis.GuanlanMobile&&location.protocol!=='guanlan:'&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname);const popup=globalThis.GuanlanMobile||location.protocol==='guanlan:'||remote?null:window.open('about:blank','_blank');try{loginPending=true;const {login}=await request('/login',{method:'POST',body:{provider:'chatgpt'}});if(closed||ticket!==attempt){popup?.close();return;}if(login.url){const url=new URL(login.url);if(url.origin!=='https://auth.openai.com')throw Error('授权地址无效');if(remote){
   if(location.protocol==='https:'&&login.manualId){
    manual={deadline:Date.now()+600000,id:login.manualId,uri:url.searchParams.get('redirect_uri'),state:url.searchParams.get('state')};
    $('manual').hidden=false;
    requestAnimationFrame(()=>{if(!closed&&manual)$('authorize').scrollIntoView({block:'nearest'});});
   }
   $('remote-login').hidden=false;$('tunnel').textContent=`ssh -N -L ${login.callbackPort}:127.0.0.1:${login.callbackPort} <SSH用户名>@${location.hostname}`;$('authorize').href=url.href;}else if(location.protocol==='guanlan:')window.open(url.href,'_blank');else{if(!popup)throw Error('浏览器阻止了登录窗口，请允许弹出窗口后重试');popup.opener=null;popup.location.href=url.href;}}status('请在官方浏览器中完成授权，然后返回观澜');void loginPoll(ticket);}catch(e){popup?.close();if(ticket!==attempt)return;resetLogin();await aiRequest('/login/cancel',{method:'POST',body:{}}).catch(()=>{});throw e;}});
 act('complete',async()=>{
  const current=manual;
  let input=$('callback').value.trim();$('callback').value='';
  if(!current||!loginPending)throw Error('请重新发起登录');
  if(input.startsWith('127.0.0.1:'))input='http://'+input;
  if(!input.startsWith(current.uri+'?')||input.includes('#')||input.length>16384)throw Error('请复制本次授权后以 127.0.0.1 开头的完整地址');
  const q=new URL(input).searchParams;
  if(q.getAll('state').length!==1||q.get('state')!==current.state)throw Error('地址与本次登录不匹配，请使用最新授权页');
  if(q.has('error'))throw Error('未获授权，请重新登录');
  if(q.getAll('code').length!==1||!q.get('code')||q.getAll('client_id').length>1)throw Error('地址不完整，请在地址栏全选并复制');
  const body={manualId:current.id,state:current.state,code:q.get('code'),clientId:q.get('client_id')??undefined};
  await request('/login/callback',{method:'POST',body});
  if(manual!==current||closed)return;
  clearRemote();status('正在验证 ChatGPT 授权…');
  clearTimeout(timer);void loginPoll(++attempt);
 });
 act('logout',async()=>{resetLogin();await request('/logout',{method:'POST',body:{}});status('已清除本机 ChatGPT 授权');});
 act('usage',async()=>{if(globalThis.GuanlanMobile){const {DeviceProfile}=await import('./mobile-native.js');await DeviceProfile.openExternal({url:'https://chatgpt.com/settings/usage'});}else window.open('https://chatgpt.com/settings/usage','_blank','noopener');});
 act('models',async()=>{await save();await readModels();});act('save',async()=>{await save();status('设置已加密保存');});
 act('test',async()=>{await save();const {job}=await request('/jobs',{method:'POST',body:{provider:settings.provider,model:$('model').value,test:true}});jobId=job.id;status('正在发送真实模型请求');try{const final=await requests.run(signal=>waitAIJob(job.id,{signal}));if(final.state!=='completed')throw Error(final.error?.message||'请求未完成');status(`真实调用成功 · ${final.result.model}\n${final.result.text}`);}finally{jobId=null;}});
 act('cancel',async()=>{resetLogin();await request('/login/cancel',{method:'POST',body:{}});if(jobId)await request('/jobs/'+jobId,{method:'DELETE'});status('操作已取消');});
 $('close').onclick=()=>onClose?.();$('provider').onchange=show;$('model-list').onchange=()=>{$('model').value=$('model-list').value;};
 $('preset').onchange=()=>{const presets={openai:['https://api.openai.com/v1','responses'],gemini:['https://generativelanguage.googleapis.com/v1beta','gemini'],deepseek:['https://api.deepseek.com','chat-completions']},p=presets[$('preset').value];if(p){$('url').value=p[0];$('format').value=p[1];$('key').value='';$('clear-key').checked=true;status('更换平台后请填写对应密钥并选择模型');}};
 const refresh=async()=>{const {settings:value}=await request('/settings');if(closed)return;settings=value;$('provider').value=value.provider;$('url').value=value.api.baseUrl;$('format').value=value.api.format;$('timeout').value=value.timeoutSeconds;$('range-timeout').value=value.rangeTimeoutSeconds;$('key-state').textContent=value.api.hasKey?'密钥已加密保存':'未保存密钥';show();};void refresh().catch(e=>status(e.message));
 return {refresh,destroy(){clearRemote();localization.destroy();closed=true;clearTimeout(timer);requests.close();if(loginPending)void aiRequest('/login/cancel',{method:'POST',body:{}}).catch(()=>{});if(jobId)void aiRequest('/jobs/'+jobId,{method:'DELETE'}).catch(()=>{});root.replaceChildren();}};
}
