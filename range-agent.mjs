import {marketBrief} from './range-web.mjs';
import {normalizedText} from './article-core.mjs';

const day=t=>new Date(t*1000).toISOString().slice(0,10);
const key=value=>normalizedText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
function identity(source){
  const url=new URL(source.url);
  for(const k of [...url.searchParams.keys()])if(/^(utm_|fbclid$|gclid$)/i.test(k))url.searchParams.delete(k);
  url.hash='';url.searchParams.sort();
  return url.href.replace(/\/$/,'');
}

// A turning candle belongs to the move that ends there. Adjacent investigations
// may use the same background, but never file the same disclosure twice.
export function planRange(context){
  const {selection:s,waves=[]}=marketBrief(context);
  if(!Number.isFinite(s?.from)||!Number.isFinite(s?.to)||s.to<=s.from)throw Error('请选择完整的行情研究区间');
  const ordered=waves.filter(w=>Number.isFinite(w.from)&&Number.isFinite(w.to)&&w.from<=w.to&&w.to>=s.from&&w.from<=s.to)
    .sort((a,b)=>Math.abs(b.changePercent)-Math.abs(a.changePercent)).slice(0,4).sort((a,b)=>a.from-b.from);
  if(!ordered.length)return [{wave:null,from:s.from,until:s.to,includeEnd:true}];
  const m=/^(\d+)(s|m|h|d|w)$/.exec(s.timeframe?.replace('W','w')||'');
  const width=m?+m[1]*({s:1,m:60,h:3600,d:86400,w:604800})[m[2]]:0;
  return ordered.map((wave,i)=>{
    const joined=ordered[i-1]?.to===wave.from;
    const from=Math.max(s.from,wave.from+(joined?width:0));
    const until=i===ordered.length-1?s.to:Math.min(s.to,wave.to+width);
    return {wave,from,until,includeEnd:until===s.to};
  }).filter(v=>v.from<v.until);
}

function describe(e,i){
  const stamp=e.precision==='date'?'报道日期：'+day(e.time)+'（时刻未知）':'报道时间：'+new Date(e.time*1000).toISOString();
  const links=e.sources.map(s=>'来源：'+s.publisher+' · '+s.title);
  return [(i+1)+'. '+e.title,e.description,e.relevance,stamp,...links].join('\n');
}

// One step is one logical model turn. Hosted searches and compatibility
// retries within that turn are not additional agent steps.
export async function runRangeAgent({context,maxSteps=0,signal,investigate,onProgress,publish}){
  const plan=planRange(context);
  if(!plan.length)throw Error('所选区间没有可研究的波段');
  const events=[],notes=[],unexplained=[],warnings=new Set(),ids=new Set(),urls=new Set(),titles=new Set();
  const opened=new Set(),cited=new Set(),sources=[];
  let steps=0,completed=0,searches=0,latest={},attempted=0;
  function snapshot(reason){
    const status=reason==='step-limit'?'已达到 Agent 步数上限，保留已核验的标注。':reason==='complete'?'已完成逐段调查。':'调查进行中，以下为已核验的阶段结果。';
    const coverage='本轮联网检索 '+searches+' 次，打开 '+opened.size+' 个不同网址，工具另提供 '+[...cited].filter(url=>!opened.has(url)).length+' 个引用网址。';
    const label='已调查 '+visited.size+'/'+plan.length+' 段 · '+steps+' 步 · '+events.length+' 条标注';
    const text=[label,status,latest.news?.readMode==='native-web'?coverage:'服务器检索原文，已尝试读取 '+attempted+' 篇。',
      ...notes,...events.map(describe),unexplained.length?'未解释的波动：\n'+unexplained.join('\n'):'',...warnings,
      '标注根据来源发布时间定位。仅有日期的来源不推断盘中时刻，时间相邻不能证明因果关系。'].filter(Boolean).join('\n\n');
    return {text,model:latest.model,usage:latest.usage,events:[...events],unexplained:[...unexplained],warnings:[...warnings],
      agent:{steps,maxSteps,completed,visited:visited.size,total:plan.length,stopReason:reason},
      news:{...latest.news,sources:[...sources],webSearches:searches,openedPages:opened.size,citedPages:cited.size,
        total:opened.size||cited.size?new Set([...opened,...cited]).size:attempted,used:events.length,readAttempted:attempted,coverage:latest.news?.readMode==='native-web'?coverage:latest.news?.coverage}};
  }
  // Serve all major moves before expanding the next lead on a single wave.
  const queue=plan.map((interval,index)=>({interval,index,lead:'',retry:false,seen:new Set(),found:0}));
  const visited=new Set();
  while(queue.length){
    const task=queue.shift();
    const {index,interval,lead}=task;
    signal.throwIfAborted();
    if(maxSteps>0&&steps>=maxSteps)return snapshot('step-limit');
    steps++;
    const label='第 '+(index+1)+'/'+plan.length+' 段 · 第 '+steps+(maxSteps?'/'+maxSteps:'')+' 步 · 已标注 '+events.length+' 条';
    const progress=message=>onProgress(label+' · '+message);
    progress('检索并核对来源…');
    const step={...interval,number:steps,waveIndex:index+1,waveCount:plan.length,lead,
      saved:events.map(e=>[day(e.time),e.title])};
    latest=await investigate(step,progress);
    signal.throwIfAborted();
    visited.add(index);
    const trace=latest.trace;
    for(const url of trace?.opened||[])opened.add(url);
    for(const url of trace?.cited||[])cited.add(url);
    searches+=latest.news?.webSearches||0;attempted+=latest.news?.readAttempted||0;
    sources.push(...(latest.news?.sources||[]));
    for(const msg of latest.warnings||[])warnings.add(msg);
    const before=events.length;
    for(const e of latest.events){
      if(e.time<interval.from||e.time>interval.until||(!interval.includeEnd&&e.time===interval.until)){
        warnings.add('已略过不在当前波段内的报道。');continue;
      }
      const refs=e.sources.map(identity),k=day(e.time)+':'+key(e.title);
      if(ids.has(e.id)||urls.has(refs[0])||titles.has(k))continue;
      ids.add(e.id);titles.add(k);for(const url of refs)urls.add(url);
      events.push(e);events.sort((a,b)=>a.time-b.time);
      task.found++;
      publish(snapshot('running'));
    }
    const added=events.length>before;
    if(added&&latest.summary)notes.push('第 '+(index+1)+' 段 · '+latest.summary.slice(0,700));
    if(!added&&latest.invalidCandidates&&!task.retry){
      task.retry=true;
      task.lead='上一条候选未通过核对。请单独打开能核实本波段事件的完整原文网址，逐字复制地址，并按实际精度填写发布日期。若仍无证据则结束这一段。';
      queue.push(task);
    }else if(added&&latest.nextLead&&key(latest.nextLead)&&!task.seen.has(key(latest.nextLead))){
      task.lead=latest.nextLead;task.seen.add(key(task.lead));queue.push(task);
    }else{
      unexplained.push(...(latest.unexplained||[]));
      if(!latest.unexplained?.length&&!task.found)unexplained.push('第 '+(index+1)+' 段没有足够的可核实证据。');
      completed++;
    }
  }
  return snapshot('complete');
}
