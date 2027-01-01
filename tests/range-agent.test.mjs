import test from 'node:test';
import assert from 'node:assert/strict';
import {createMobileAI} from '../prototype/mobile-ai.js';
import {planRange} from '../range-agent.mjs';
import {webRequest,webResult} from '../range-web.mjs';
import {rangeAnnotationUpdates} from '../prototype/news-annotations.js';
import {eventShapes} from '../prototype/event-layout.js';
const from=Date.UTC(2024,0,1)/1000,day=86400;
const selection={symbol:'DEMO',from,to:from+day*21,timeframe:'1d'};
const context={kind:'chart-range',selection,drawingId:'test',drawingScope:'private',waves:[]};
const input={model:'test',prompt:'Events',context};
const owner={};
function fixture(t,fetcher){
 const store=new Map();
 const ai=createMobileAI({owner:()=>owner,storage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},flush:async()=>{},
  chatgpt:{access:async()=>'fixture',close:async()=>{}},fetcher});
 t.after(()=>ai.close());return ai;
}
const event=i=>({title:'披露'+i,description:'事件'+i,relevance:'时间相邻',sourceIds:[],sentiment:0,
 verifiedSources:[{url:'https://issuer.example/event/'+i,title:'issuer '+i,publishedAt:new Date((from+day*i)*1000).toISOString(),precision:'second',excerpt:'说明'}]});
const result=(list,nextLead='',opened=list)=>({output:[
 {type:'web_search_call',status:'completed',action:{type:'search'}},
 ...opened.map(e=>({type:'web_search_call',status:'completed',action:{type:'open_page',url:e.verifiedSources[0].url}})),
 {type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'brief',events:list,unexplained:[],nextLead})}]}]});
const stream=(...args)=>new Response('data: '+JSON.stringify({type:'response.completed',response:result(...args)})+'\n\n');
test('unlimited agent exceeds eight verified events and steps with no hosted-tool budget',async t=>{
 let calls=0;
 const ai=fixture(t,async(u,o)=>{
   const payload=JSON.parse(o.body);
   assert.ok(!('max_tool_calls' in payload));assert.doesNotMatch(payload.input[0].content,/最多执行 8|最多 8 项|private/);
   ++calls;
   return stream([event(calls)],calls<11?'lead '+calls:'');
 });
 const job=await ai.start(input),final=await ai.wait(job.id);
 assert.equal(final.state,'completed',final.error?.message);
 assert.equal(calls,11);assert.equal(final.result.events.length,11);
 assert.equal(final.result.agent.steps,11);assert.equal(final.result.news.openedPages,11);
 const list=Array.from({length:11},(_,i)=>event(i+1)),record=result(list);
 assert.equal(webResult(record,record.output.at(-1).content[0].text,context).events.length,11);
 const saved={...final.result,...context,events:final.result.events.map((e,i)=>({...e,price:i+1,barTime:e.time}))};
 const drawing={id:'test',type:'airange',anchors:[{time:from*1000},{time:selection.to*1000}]};
 const updates=rangeAnnotationUpdates({drawings:[drawing]},saved,(_,value)=>({serialize:()=>value}));
 assert.equal(updates.length,12);
 const shape=eventShapes({props:updates[10].props,width:1900,height:800,points:[[1540,340]],x:ms=>140*(ms/1000-from)/day,y:()=>340});
 assert.ok(shape.some(s=>s.kind==='text'&&s.text.includes('11')));
});
test('first event is available while next request is blocked and survives manual cancellation',async t=>{
 let unblock,second=new Promise(resolve=>unblock=resolve),calls=0;
 const ai=fixture(t,async(u,{signal})=>{
   if(++calls===1)return stream([event(1)],'next');
   unblock();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 });
 const job=await ai.start(input);await second;
 const progress=ai.get(job.id);
 assert.equal(progress.state,'running');assert.equal(progress.partial.events.length,1);assert.equal(progress.revision,1);
 const terminal=(await ai.request('/jobs/'+job.id,'DELETE')).job;
 assert.equal(terminal.state,'cancelled');assert.equal(terminal.partial.events.length,1);assert.match(terminal.error.message,/取消/);
});
test('positive step limit is per job, stored and rejects invalid values',async t=>{
 let calls=0;const ai=fixture(t,async()=>stream([event(++calls)],'next'+calls));
 assert.equal(ai.settings().agentMaxSteps,0);
 for(const n of [-1,0.5,'2',null,Infinity])await assert.rejects(ai.save({agentMaxSteps:n}));
 await ai.save({agentMaxSteps:2});assert.equal(ai.settings().agentMaxSteps,2);
 const first=await ai.start(input);await ai.save({agentMaxSteps:0});
 const done=await ai.wait(first.id);assert.equal(done.result.agent.stopReason,'step-limit');
 assert.equal(done.result.events.length,2);assert.equal(calls,2);
});
test('waves are investigated chronologically and repeated or unvisited claims are not plotted',async t=>{
 const waves=[{from,to:from+day*3,changePercent:4},{from:from+day*3,to:from+day*19,changePercent:-8}];
 const ranges=planRange({...context,waves});
 assert.equal(ranges.length,2);assert.equal(ranges[0].until,ranges[1].from);
 let calls=0;const ai=fixture(t,async()=>++calls===1?stream([event(1)]):stream([event(1),event(7),event(13)],'',[event(1),event(7)]));
 const job=await ai.start({...input,context:{...context,waves}});
 const done=await ai.wait(job.id);
 assert.equal(done.result.agent.completed,2);
 assert.deepEqual(done.result.events.map(e=>e.title),['披露1','披露7']);
});
test('empty research stops despite unsupported leads and never invents markers',async t=>{
 const ai=fixture(t,async()=>stream([],'investigate again'));
 const done=await ai.wait((await ai.start(input)).id);
 assert.equal(done.result.agent.steps,1);assert.deepEqual(done.result.events,[]);
});
test('a prolific wave cannot consume the budget before other waves get a turn',async t=>{
 const waves=[{from,to:from+day*3,changePercent:4},{from:from+day*3,to:from+day*19,changePercent:-8}];
 let calls=0;
 const ai=fixture(t,async(u,o)=>{
  const q=JSON.parse(o.body).input[0].content;
  assert.ok(q.includes('"waveIndex":'+[1,2,1][calls]));
  if(calls===2)assert.ok(q.includes('another report'));
  return ++calls===1?stream([event(1)],'another report'):stream([event(calls===2?9:2)]);
 });
 const done=await ai.wait((await ai.start({...input,context:{...context,waves}})).id);
 assert.equal(done.state,'completed',done.error?.message);
 assert.equal(done.result.agent.visited,2);assert.equal(done.result.agent.completed,2);
 assert.deepEqual(done.result.events.map(e=>e.title),['披露1','披露2','披露9']);
});
test('timeout protects the entire job and retains committed results',async t=>{
 let calls=0;const ai=fixture(t,async(u,{signal})=>{
   if(++calls===1)return stream([event(1)],'more');
   return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 });
 await ai.save({rangeTimeoutSeconds:10});
 const final=await ai.wait((await ai.start(input)).id);
 assert.equal(final.state,'cancelled');assert.match(final.error.message,/超时/);
 assert.equal(final.partial.events.length,1);
});
