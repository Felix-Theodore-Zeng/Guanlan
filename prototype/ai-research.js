import {anchorEvent} from './news-annotations.js';
import {installLocalization} from './locale-dom.js';
import {uiLanguage,translateText} from './i18n.js';
import {createRequestScope} from './request-scope.js';
import {aiRequest,waitAIJob,AI_PANEL_STYLE,AI_PROVIDER_NAMES} from './ai-client.js';

/** Real generation UI. getContext supplies observed data, not fabricated quotes.
 * onSave receives {body,question,provider,model,sources,generatedAt,kind}. */
export function mountAIResearch(container,{getContext=()=>null,onSettings,onSave,onResult,onEvent}={}){
  let selectionContext=null,storedReadOnly=false;
  const root=container.shadowRoot||container.attachShadow({mode:'open'});
  root.innerHTML=`<style>${AI_PANEL_STYLE}:host{height:100%}section{display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;padding:12px;overflow:auto}.controls{flex:none}.output{min-height:140px;flex:1 0 auto}.row select{font-size:12px}.actions{margin:6px 0}</style><section><div class="controls"><div data-range-context hidden><span data-range-label></span><button data-clear-range>退出区间分析</button></div><div class="row"><select aria-label="AI 提供方" data-provider><option value="chatgpt">ChatGPT 账户</option><option value="api">API</option></select><button data-settings>连接设置</button></div><label>模型<select data-model><option value="">选择模型</option></select></label><label>研究问题<textarea data-prompt rows="4" placeholder="比较当前品种的区间走势，列出支持与相反证据，并说明数据限制。"></textarea></label><p class="muted">发送当前图表的行情快照、来源和统计口径。模型回答与本地计算结果分别保存。</p><div class="actions"><button class="primary" data-run>开始 AI 研究</button><button data-cancel hidden>取消</button><button data-save disabled>保存到研究笔记</button></div><div class="status" role="status" aria-live="polite" data-status></div></div><div class="output"><div class="result-meta" data-meta hidden></div><div data-events></div><div class="answer" data-answer></div></div></section>`;
  const localization=installLocalization(root);
  const requests=createRequestScope(),request=(path,options={})=>requests.run(signal=>aiRequest(path,{...options,signal}),{signal:options.signal});
  const $=selector=>root.querySelector(selector);let disposed=false,settings,jobId=null,pollController=null,busy=false,lastResult=null,savingResult=null,savedResult=null,refreshToken=0,modelsLoading=true,connectionReady=false,pendingRefresh=false;
  const status=(text,state='')=>{if(disposed)return;$('[data-status]').textContent=text;$('[data-status]').dataset.state=state;};
  const controls=()=>{if(disposed)return;$('[data-provider]').disabled=busy||!settings;$('[data-model]').disabled=busy||modelsLoading;$('[data-run]').disabled=busy||modelsLoading||!connectionReady||storedReadOnly;$('[data-settings]').disabled=busy;$('[data-clear-range]').disabled=busy;};
  async function loadModels(){if(busy){pendingRefresh=true;return;}const token=++refreshToken,provider=$('[data-provider]').value;modelsLoading=true;connectionReady=false;$('[data-model]').replaceChildren(new Option('正在读取此提供方的模型…',''));$('[data-model]').value='';controls();status('检查模型连接…');try{const {status:connection}=await request(`/providers/${provider}/status`);if(disposed||token!==refreshToken)return;const models=connection.models||[],configured=settings?.[provider]?.model||'';const select=$('[data-model]');select.replaceChildren(new Option(provider==='api'?'使用已配置模型':provider==='chatgpt'?'选择模型':'选择模型',''));for(const model of models)select.add(new Option(model.name||model.id,model.id));if(configured&&!models.some(model=>model.id===configured))select.add(new Option(configured,configured));select.value=configured;connectionReady=provider==='api'?Boolean(configured):connection.available&&connection.authenticated===true;status(connection.authenticated===true?`${AI_PROVIDER_NAMES[provider]} · 已登录`:(connection.error?.message||connection.message||'未连接'),connection.authenticated===true?'ok':connection.error?'error':'');}catch(error){if(!disposed&&token===refreshToken){connectionReady=false;status(error.message,'error');}}finally{if(!disposed&&token===refreshToken){modelsLoading=false;controls();}}}
  $('[data-provider]').addEventListener('change',()=>void loadModels());$('[data-settings]').addEventListener('click',()=>onSettings?.());
  async function run(){
    if(busy||disposed||modelsLoading||!connectionReady||storedReadOnly)return;const question=$('[data-prompt]').value.trim(),provider=$('[data-provider]').value,model=$('[data-model]').value||settings?.[provider]?.model||'';if(!question){status('请输入研究问题。','error');return;}busy=true;refreshToken++;pollController=new AbortController();controls();$('[data-cancel]').hidden=false;$('[data-save]').disabled=true;lastResult=null;$('[data-events]').replaceChildren();$('[data-answer]').textContent='';$('[data-meta]').hidden=true;$('[data-meta]').textContent='';status('准备真实行情上下文…');
    try{
      const context=selectionContext??await getContext({signal:pollController.signal});pollController.signal.throwIfAborted();if(disposed)return;
      const {job}=await aiRequest('/jobs',{method:'POST',body:{provider,model,prompt:question,context:{...context,language:uiLanguage()}}});if(disposed||pollController.signal.aborted){await aiRequest(`/jobs/${job.id}`,{method:'DELETE'});pollController.signal.throwIfAborted();return;}jobId=job.id;status(`${AI_PROVIDER_NAMES[provider]} 正在研究…`);
      const snapshots=context?.snapshots||{};
      const sources=Array.isArray(context?.sources)?context.sources:Object.entries(snapshots).map(([asset,snapshot])=>({asset,label:snapshot?.source?.name||asset,symbol:snapshot?.source?.symbol,timeframe:snapshot?.timeframe||context?.timeframe,asOf:snapshot?.asOf,delay:snapshot?.delay?.label}));
      let revision=0;
      const present=async(result,partial)=>{
        if(disposed)return;
        lastResult={body:result.text,question,provider:result.provider,model:result.model,sources,
          generatedAt:result.generatedAt,kind:'ai-generated',selection:context?.selection||null,
          drawingId:context?.drawingId||null,scope:context?.drawingScope||null,news:result.news||null,
          agent:result.agent||null,events:(result.events||[]).map(event=>anchorEvent(event,context))};
        $('[data-answer]').textContent=result.text;
        $('[data-meta]').textContent=(partial?'阶段结果':'AI 生成')+' · '+AI_PROVIDER_NAMES[result.provider]+' · '+result.model+' · '+new Date(result.generatedAt).toLocaleString(uiLanguage());
        $('[data-meta]').hidden=false;
        $('[data-save]').disabled=partial||!onSave;
        renderEvents(lastResult);
        // Serialize drawing writes across polls. Ignore unchanged revisions.
        await onResult?.(lastResult);
      };
      const final=await waitAIJob(job.id,{signal:pollController.signal,onUpdate:async update=>{
        if(disposed)return;
        if(update.progress)status(update.progress);
        if(update.partial&&update.revision>revision){
          revision=update.revision;
          await present(update.partial,true);
        }
      }});
      if(disposed)return;
      if(final.state!=='completed'){
        if(lastResult){
          const explanation=final.error?.message||'研究中止';
          lastResult={...lastResult,agent:{...lastResult.agent,stopReason:final.state},
            body:explanation+'，已保留 '+lastResult.events.length+' 条核验标注。\n'+lastResult.body.replace('调查进行中，以下为已核验的阶段结果。','')};
          $('[data-answer]').textContent=lastResult.body;
          await onResult?.(lastResult);
        }
        throw Error((final.error?.message||'研究未完成。')+(lastResult?'，保留已标注的 '+lastResult.events.length+' 条事件。':''));
      }
      await present(final.result,false);
      if(disposed)return;
      status('AI 研究完成。','ok');
      if(context?.kind==='chart-range'){
        const info=lastResult.agent,limit=info?.stopReason==='step-limit';
        status((limit?'已达最大执行步数。':'')+(info?'已调查 '+info.completed+'/'+info.total+' 段 · '+info.steps+' 步。':'')+
          (lastResult.events.length?'已标注 '+lastResult.events.length+' 个事件，点击图中标签查看证据。':'没有可核实的区间事件，请查看来源和未解释波动。'),'ok');
      }
    }catch(error){
      if(jobId&&!disposed&&!pollController?.signal.aborted)void aiRequest('/jobs/'+jobId,{method:'DELETE'}).catch(()=>{});
      if(!disposed)status(error.name==='AbortError'?'研究已取消。':error.message,error.name==='AbortError'?'':'error');}
    finally{jobId=null;busy=false;if(!disposed){$('[data-cancel]').disabled=false;controls();$('[data-cancel]').hidden=true;if(pendingRefresh){pendingRefresh=false;void refresh().catch(error=>status(error.message,'error'));}}}
  }
  function prepareSelection(context){
    if(busy)throw Error('已有 AI 任务正在运行，请完成或取消后再选择');
    selectionContext=context;storedReadOnly=false;$('[data-range-context]').hidden=false;
    $('[data-range-label]').textContent=`${context.selection.symbol} · ${new Date(context.selection.from*1000).toLocaleDateString('zh-CN')} → ${new Date(context.selection.to*1000).toLocaleDateString('zh-CN')}`;
    $('[data-prompt]').value=translateText(`分析 ${context.selection.symbol} 从 ${new Date(context.selection.from*1000).toISOString()} 到 ${new Date(context.selection.to*1000).toISOString()} 的选区：检索相关市场消息，核对报道时间与主要波段，为有证据的事件创建图上标记；保留无法解释的波动，区分事实与推断。`);
    controls();status(context.selection.partial?'选区历史尚未全部加载；本次仅分析已加载行情。':'已选择区间，点击开始 AI 研究。');
  }
  function renderEvents(result){
    const target=$('[data-events]');target.replaceChildren();
    for(const event of result.events||[]){const button=document.createElement('button');button.type='button';button.textContent=(event.precision==='date'?new Date(event.time*1000).toISOString().slice(0,10):new Date(event.time*1000).toLocaleDateString('zh-CN'))+' · '+event.title+'　'+event.sources.length+' 个来源';button.style.borderLeft='3px solid '+(event.sentiment>0?'#10b7d5':event.sentiment<0?'#ef912e':'#9e94d9');button.style.cssText+=';display:block;text-align:left;width:100%;margin:6px 0';button.addEventListener('click',()=>onEvent?.(event,result));target.append(button);}
  }
  $('[data-clear-range]').addEventListener('click',()=>{if(busy)return;selectionContext=null;storedReadOnly=false;$('[data-range-context]').hidden=true;controls();status('下次研究使用当前图表。');});
  $('[data-run]').addEventListener('click',run);
  $('[data-cancel]').addEventListener('click',async()=>{
    const id=jobId;
    if(!id){pollController?.abort();status('研究已取消。');return;}
    $('[data-cancel]').disabled=true;status('正在停止研究…');
    try{await aiRequest('/jobs/'+id,{method:'DELETE'});}
    catch(error){if(!disposed&&jobId===id){status(error.message,'error');$('[data-cancel]').disabled=false;}}
  });
  $('[data-save]').addEventListener('click',async()=>{if(!lastResult||!onSave||savingResult===lastResult||savedResult===lastResult)return;const result=lastResult;savingResult=result;$('[data-save]').disabled=true;try{await onSave(result);savedResult=result;if(lastResult===result)status('已保存到研究笔记。','ok');}catch(error){if(lastResult===result)status(error.message,'error');}finally{if(savingResult===result)savingResult=null;if(!disposed&&lastResult===result)$('[data-save]').disabled=savedResult===result;}});
  async function refresh(){if(busy){pendingRefresh=true;return;}const result=await request('/settings');if(disposed)return;settings=result.settings;$('[data-provider]').value=settings.provider;await loadModels();}
  controls();
  const initialized=refresh().catch(error=>status(error.message,'error'));
  return {refresh,prepareSelection,get busy(){return busy;},showResult(result,context=null){
    if(busy)throw Error('请等待当前研究完成或取消');
    if(context)prepareSelection(context);else{selectionContext=null;storedReadOnly=true;$('[data-range-context]').hidden=false;$('[data-range-label]').textContent='已保存的区间研究';controls();}
    lastResult=result;$('[data-answer]').textContent=result.body;$('[data-meta]').textContent=`已保存的区间研究 · ${new Date(result.generatedAt).toLocaleString(uiLanguage())}`;$('[data-meta]').hidden=false;$('[data-save]').disabled=!onSave;renderEvents(result);status(`${result.events?.length||0} 条消息标记。${context?'点击开始可重新分析。':'重新分析需先加载原选区历史。'}`);
  },async runSelection(context){await initialized;if(busy)throw Error('已有 AI 任务正在运行，请完成或取消后再选择');if(!connectionReady){await refresh();if(!connectionReady)throw Error('请先在 AI 接入设置中连接可用模型');}prepareSelection(context);return run();},destroy(){localization.destroy();disposed=true;requests.close();refreshToken++;pollController?.abort();if(jobId)void aiRequest(`/jobs/${jobId}`,{method:'DELETE'}).catch(()=>{});root.replaceChildren();}};
}
