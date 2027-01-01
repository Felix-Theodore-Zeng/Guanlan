import {accountStorage,flushAccountStorage} from './account-storage.js';
import {vaultSession} from './vault-session.js';
import {preparePrompt} from './ai-prompt.js';
import {createMarketNews} from '../market-news.mjs';
import {searchOriginalArticles,articleAnalysisPrompt} from '../news-analysis.mjs';
import {runRangeAgent} from '../range-agent.mjs';
import {webRequest,webResult} from '../range-web.mjs';
import {parseRangeAnalysis} from '../range-analysis.mjs';
import {fetchNewsPage} from './mobile-article.js';
const KEY='guanlan.mobile.ai.v1',defaults={provider:'chatgpt',timeoutSeconds:120,rangeTimeoutSeconds:300,agentMaxSteps:0,chatgpt:{model:''},api:{model:'',format:'responses',baseUrl:'https://api.openai.com/v1',apiKey:''}};
const copy=structuredClone;
// Some streaming backends send the text and search actions in separate
// output_item.done events, then only a receipt in response.completed.
function completedStream(raw){
 const items=new Map(),parts=new Map();
 let completed;
 for(const chunk of raw.split(/\r?\n\r?\n/)){
  const data=chunk.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
  if(!data||data==='[DONE]')continue;
  const e=JSON.parse(data);
  if(['error','response.failed','response.incomplete','response.cancelled'].includes(e.type))throw Error('模型请求未完整完成');
  if(e.type==='response.completed'){completed=e.response;continue;}
  const i=e.output_index;
  if(!Number.isSafeInteger(i)||i<0)continue;
  if(e.type==='response.output_item.done'&&e.item)items.set(i,e.item);
  if(e.type==='response.content_part.done'||e.type==='response.output_text.done'){
   const part=e.part||{type:'output_text',text:e.text};
   if(part.type!=='output_text'||typeof part.text!=='string'||!Number.isSafeInteger(e.content_index)||e.content_index<0)continue;
   if(!parts.has(i))parts.set(i,new Map());
   const row=parts.get(i);
   const prior=row.get(e.content_index);
   if(prior?.id&&e.item_id&&prior.id!==e.item_id)throw Error('模型响应流中的消息编号不一致');
   if(e.part||!row.has(e.content_index))row.set(e.content_index,{part,id:e.item_id});
  }
 }
 if(!completed)throw Error('模型响应流未返回完成事件');
 if(completed.status&&completed.status!=='completed')throw Error('模型请求未完整完成');
 const ordered=map=>[...map].sort(([a],[b])=>a-b);
 for(const [index,row] of parts){
  const item=items.get(index);
  if(item&&(item.type!=='message'||item.content?.length))continue;
  const content=ordered(row).map(([,v])=>v);
  const id=item?.id||content[0].id;
  if(content.some(v=>id&&v.id&&v.id!==id))throw Error('模型响应流中的消息编号不一致');
  items.set(index,{type:'message',id,...item,content:content.map(v=>v.part)});
 }
 const output=Array.isArray(completed.output)?[...completed.output]:[],extra=[];
 // The terminal copy is authoritative. Do not count a repeated tool call twice.
 for(const [index,item] of ordered(items)){
  if(!['message','web_search_call'].includes(item.type))continue;
  const same=item.id?output.findIndex(o=>o?.id===item.id):-1;
  const at=same>=0?same:index;
  const existing=output[at];
  if(!existing){extra.push(item);continue;}
  if(existing.type!==item.type||(existing.id&&item.id&&existing.id!==item.id)){
   if(item.id&&existing.id)extra.push(item);
   continue;
  }
  if(item.type==='message'&&!existing.content?.length||item.type==='web_search_call'&&!existing.action)
   output[at]={...item,...existing,...(item.type==='message'?{content:item.content}:{action:item.action})};
 }
 return {...completed,output:[...output,...extra]};
}
export function parseMobileAIResponse(raw,format,onResponse){
 const value=format==='sse'?completedStream(raw):JSON.parse(raw);
 const messages=(value.output||[]).filter(o=>o&&(!o.status||o.status==='completed')&&o.phase!=='commentary'&&(!o.type||o.type==='message'));
 const final=messages.filter(o=>o.phase==='final_answer');
 const text=format==='gemini'?value.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join(''):format==='chat-completions'?value.choices?.[0]?.message?.content:value.output_text||(final.length?final:messages).flatMap(o=>o.content||[]).filter(p=>p.type==='output_text').map(p=>p.text).join('\n');
 if(typeof text!=='string'||!text.trim()||text.length>500000)throw Error('模型未返回有效的完整文本');
 onResponse?.(value);return {text,usage:value.usage||value.usageMetadata||null,model:value.model||value.modelVersion};
}
export function createMobileAI({fetcher,chatgpt,storage=accountStorage,flush=flushAccountStorage,owner=vaultSession,maxConcurrent=2,searchNews,readArticlePage,searchOriginals=searchOriginalArticles}){
 const jobs=new Map(),controllers=new Set();let generation=0;const newsService=createMarketNews({fetcher});
 function settings(){try{const saved=JSON.parse(storage.getItem(KEY)||'{}');return {...copy(defaults),...saved,api:{...defaults.api,...saved.api},chatgpt:{...defaults.chatgpt,...saved.chatgpt}};}catch{return copy(defaults);}}
 function publicSettings(){const s=settings();s.api.hasKey=!!s.api.apiKey;delete s.api.apiKey;return s;}
 async function save(patch){const s=settings();if(patch.provider!==undefined){if(!['chatgpt','api'].includes(patch.provider))throw Error('支持 ChatGPT 官方授权和 API');s.provider=patch.provider;}
  if(patch.agentMaxSteps!==undefined){
   if(!Number.isSafeInteger(patch.agentMaxSteps)||patch.agentMaxSteps<0)throw Error('最大执行步数须为非负整数，0 表示不设上限');
   s.agentMaxSteps=patch.agentMaxSteps;
  }
  for(const name of ['timeoutSeconds','rangeTimeoutSeconds'])if(patch[name]!==undefined){const n=patch[name];if(!Number.isInteger(n)||n<10||n>900)throw Error('超时须为 10–900 秒');s[name]=n;}
  for(const name of ['chatgpt','api'])if(patch[name]?.model!==undefined){if(typeof patch[name].model!=='string'||patch[name].model.length>160)throw Error('模型 ID 无效');s[name].model=patch[name].model.trim();}
  const api=patch.api;if(api){if(api.baseUrl!==undefined){const u=new URL(api.baseUrl);if((u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))||u.username||u.password||u.search||u.hash)throw Error('请填写 HTTPS API 地址；本机服务可用 localhost HTTP');const next=u.href.replace(/\/$/,'');if(next!==s.api.baseUrl&&!api.apiKey&&!api.clearKey)throw Error('更换 API 地址时请重新填写密钥或勾选清除密钥');s.api.baseUrl=next;}
   if(api.format!==undefined){if(!['responses','chat-completions','gemini'].includes(api.format))throw Error('不支持的 API 协议');s.api.format=api.format;}
   if(api.clearKey)s.api.apiKey='';else if(api.apiKey){if(typeof api.apiKey!=='string'||api.apiKey.length>8192||/[\r\n\0]/.test(api.apiKey))throw Error('API Key 格式无效');s.api.apiKey=api.apiKey.trim();}}
  storage.setItem(KEY,JSON.stringify(s));await flush();return publicSettings();
 }
 async function authorized(provider,snapshot=settings()){if(!['chatgpt','api'].includes(provider))throw Error('不支持此 AI 提供方');if(provider==='chatgpt')return {baseUrl:'https://api.openai.com/v1',format:'sse',key:await chatgpt.access()};const s=snapshot.api;return {...s,key:s.apiKey};}
 async function remote(config,suffix,body,{signal,timeout=30000}={}){const c=new AbortController();controllers.add(c);const headers={'Content-Type':'application/json',...(config.format==='gemini'?{'x-goog-api-key':config.key}:config.key?{Authorization:'Bearer '+config.key}:{})};try{const r=await fetcher(config.baseUrl+suffix,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.any([c.signal,signal||AbortSignal.timeout(timeout)]),nativeTimeout:timeout,maxBytes:8*1024*1024});if(!r.ok){let detail='';try{const error=await r.json();detail=String(error.error?.message||error.detail||'').slice(0,600).replaceAll(config.key||'\0','[已隐藏]');}catch{}throw Error(`模型服务返回 HTTP ${r.status}${detail?'：'+detail:''}${[401,403].includes(r.status)?'，请检查授权或密钥':r.status===429?'，请检查额度或稍后重试':''}`);}const text=await r.text();if(new TextEncoder().encode(text).length>8*1024*1024)throw Error('模型响应过大');return new Response(text,{status:r.status,headers:r.headers});}finally{controllers.delete(c);}}
 async function models(provider){const config=await authorized(provider),r=await remote(config,'/models'),v=await r.json();const list=config.format==='gemini'?v.models?.filter(m=>m.supportedGenerationMethods?.includes('generateContent')).map(m=>({id:m.name.replace(/^models\//,''),name:m.displayName||m.name})):provider==='chatgpt'?v.models?.filter(m=>m.visibility==='list').map(m=>({id:m.slug,name:m.display_name||m.slug})):v.data?.map(m=>({id:m.id,name:m.id}));if(!Array.isArray(list))throw Error('未取得有效模型列表，可在 API 设置中输入模型 ID');return list;}
 function visible(j){const {controller,promise,...value}=j;return value;}
 async function start(input){if([...jobs.values()].filter(j=>j.state==='running').length>=maxConcurrent)throw Error('已有两个研究任务，请等待或取消');const user=owner(),ticket=generation,s=settings(),provider=input.provider||s.provider;if(!['chatgpt','api'].includes(provider))throw Error('不支持此 AI 提供方');const model=input.model||s[provider].model;if(!model)throw Error('请先选择模型');const prompt=preparePrompt(input.prompt,input.context,input.test===true);const context=input.context,range=!input.test&&context?.kind==='chart-range';const controller=new AbortController(),job={id:crypto.randomUUID(),provider,model,state:'running',createdAt:Date.now(),test:!!input.test,progress:'正在调用模型',controller};jobs.set(job.id,job);while(jobs.size>30){const old=[...jobs].find(([,j])=>j.state!=='running');if(!old)break;jobs.delete(old[0]);}
  const duration=(range?s.rangeTimeoutSeconds:s.timeoutSeconds)*1000,timer=setTimeout(()=>controller.abort(new DOMException('研究超时','TimeoutError')),duration);
  job.promise=(async()=>{try{const config=await authorized(provider,s);const onProgress=value=>job.progress=value;
    const signal=controller.signal;
    const check=()=>{signal.throwIfAborted();if(ticket!==generation||owner()!==user)throw Error('账户已锁定，研究已取消');};
    const decorate=value=>({...value,provider,model:value.model||model,generatedAt:new Date().toISOString(),kind:'ai-generated',contextProvided:!!context});
    const basic=async text=>{
      const format=config.format;
      const body=format==='gemini'?{contents:[{role:'user',parts:[{text}]}]}:['responses','sse'].includes(format)?{model,input:[{role:'user',content:text}],store:false,stream:format==='sse'}:{model,messages:[{role:'user',content:text}],stream:false};
      const suffix=format==='gemini'?'/models/'+encodeURIComponent(model)+':generateContent':['responses','sse'].includes(format)?'/responses':'/chat/completions';
      const response=await remote(config,suffix,body,{signal,timeout:duration});
      check();return parseMobileAIResponse(await response.text(),format);
    };
    let nativeWeb=provider==='chatgpt'||config.format==='responses'&&config.key&&config.baseUrl==='https://api.openai.com/v1';
    let compatibility=false;
    async function investigate(step,progress){
      check();
      if(nativeWeb){
        const payload=webRequest(context,input.prompt,model,config.format==='sse',step);
        const send=()=>{
          if(compatibility){delete payload.text;delete payload.include;delete payload.tool_choice;}
          return remote(config,'/responses',payload,{signal,timeout:duration});
        };
        let response;
        try{response=await send();}
        catch(error){
          check();
          if(!/HTTP (400|422)\b/.test(error.message))throw error;
          if(!compatibility&&/schema|text\.format|tool_choice|include|structured|unsupported parameter/i.test(error.message)){
            compatibility=true;
            try{response=await send();}catch(e){check();if(!/HTTP (400|422)\b/.test(e.message))throw e;}
          }
        }
        if(response){
          let record;
          const answer=parseMobileAIResponse(await response.text(),config.format,value=>record=value);
          check();progress('核对原文链接与报道时间…');
          const result=webResult(record,answer.text,context);
          if(!result.news.webSearches&&!result.news.openedPages&&!result.news.citedPages){
            throw Error('本步未取得任何联网工具记录，无法核实来源。');
          }
          return {...answer,...result};
        }
        nativeWeb=false;
      }
      const segment={...context,selection:{...context.selection,from:step.from,to:step.until},waves:step.wave?[step.wave]:[]};
      progress('服务器检索原文…');
      const candidates=await (searchNews||newsService.retrieve)(segment,{signal,onProgress:progress});
      const news=await searchOriginals(segment,candidates,{signal,fetcher,readPage:readArticlePage||((url,options)=>fetchNewsPage(url,{...options,fetcher})),onProgress:progress});
      check();
      const answer=await basic(articleAnalysisPrompt(segment,news,input.prompt));
      const result=parseRangeAnalysis(answer.text,news,context,{visitedURLs:new Set(news.articles.map(a=>a.url)),requireFullText:true});
      return {...answer,...result,summary:result.text.split('\n\n')[0]};
    }
    const result=range?await runRangeAgent({context,maxSteps:s.agentMaxSteps,signal,investigate,onProgress,
      publish:value=>{check();job.revision=(job.revision||0)+1;job.partial=decorate(value);
        job.progress='已核验 '+value.events.length+' 条事件，正在标注…';}
    }):await basic(prompt);
    check();
    job.result=decorate({...result,...(!range?{agent:{steps:1,maxSteps:s.agentMaxSteps,stopReason:'complete'}}:{})});
    delete job.partial;
    job.state='completed';job.progress='研究完成';
   }catch(e){job.state=controller.signal.aborted?'cancelled':'failed';job.error={message:controller.signal.aborted?(controller.signal.reason?.name==='TimeoutError'?'研究超时，已停止':'研究已取消'):e.message};}finally{clearTimeout(timer);job.finishedAt=Date.now();}})();return visible(job);
 }
 async function request(path,method,body={}){
  const route=path.replace('/api/ai','');if(route==='/settings')return {ok:true,settings:method==='PATCH'?await save(body):publicSettings()};
  if(route==='/login'){if(body.provider&&body.provider!=='chatgpt')throw Error('此提供方不支持账户登录');return {ok:true,login:await chatgpt.start()};}if(route==='/login/status')return {ok:true,login:await chatgpt.poll()};if(route==='/logout'){await chatgpt.logout();return {ok:true};}
  if(route==='/login/cancel'){await chatgpt.cancel();return {ok:true};}
  if(route.startsWith('/models/'))return {ok:true,models:await models(route.split('/').at(-1))};
  if(/^\/providers\/(chatgpt|api)\/status$/.test(route)){const provider=route.split('/')[2];if(provider==='api')return {ok:true,status:{available:true,authenticated:null,models:[],message:'请运行真实连接测试'}};const state=chatgpt.status();return {ok:true,status:{available:true,authenticated:state.sharing,...state,models:state.sharing?await models(provider):[]}};}
  if(route==='/jobs'&&method==='POST')return {ok:true,job:await start(body)};
  if(route.startsWith('/jobs/')){const job=jobs.get(route.split('/').at(-1));if(!job)throw Error('研究任务不存在');if(method==='DELETE'){job.controller.abort();await job.promise;}return {ok:true,job:visible(job)};}
  throw Error('不支持的 AI 操作');
 }
 return {request,save,settings:publicSettings,start,models,get:id=>{const j=jobs.get(id);if(!j)throw Error('研究任务不存在');return visible(j);},wait:async id=>{const j=jobs.get(id);if(!j)throw Error('研究任务不存在');await j.promise;return visible(j);},async close(){generation++;for(const job of jobs.values())job.controller.abort();for(const c of controllers)c.abort();await chatgpt.close();await Promise.allSettled([...jobs.values()].map(j=>j.promise));jobs.clear();}};
}
