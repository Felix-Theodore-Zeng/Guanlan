import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAIResearch} from '../prototype/ai-research.js';
import {mountAISettings} from '../prototype/ai-settings.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const settings={provider:'chatgpt',timeoutSeconds:120,chatgpt:{model:'chatgpt-real'},api:{model:'api-real',baseUrl:'https://api.example.test/v1',format:'responses',hasKey:false}};
const json=value=>new Response(JSON.stringify({ok:true,...value}),{headers:{'content-type':'application/json'}});
class Element{
  value='';disabled=false;hidden=false;textContent='';dataset={};children=[];listeners=new Map();
  addEventListener(name,fn){this.listeners.set(name,fn);}
  async fire(name){return (this.listeners.get(name)||this['on'+name])?.({target:this});}
  replaceChildren(...children){this.children=children;this.value=children[0]?.value||'';}
  add(child){this.children.push(child);}
}
function dom(t){
  const original=globalThis.Option;globalThis.Option=class{constructor(text,value){this.text=text;this.value=value;}};t.after(()=>{if(original===undefined)delete globalThis.Option;else globalThis.Option=original;});
  const nodes=new Map(),root={innerHTML:'',querySelector(selector){if(!nodes.has(selector))nodes.set(selector,new Element());return nodes.get(selector);},replaceChildren(){this.cleared=true;}};
  const container={attachShadow(){this.shadowRoot=root;return root;}};return {container,$:name=>root.querySelector(`[data-${name}]`)};
}
function connected(id){return {available:true,authenticated:true,models:[{id:`${id}-real`,name:`${id} actual model`}]};}

test('switching providers immediately clears the old model and ignores late discovery responses',async t=>{
  const {container,$}=dom(t),chatgpt=defer(),agy=defer();
  t.mock.method(globalThis,'fetch',url=>url.endsWith('/settings')?Promise.resolve(json({settings})):url.includes('/chatgpt/')?chatgpt.promise:agy.promise);
  const panel=mountAIResearch(container);t.after(()=>panel.destroy());await flush();
  $('model').value='old-chatgpt';$('provider').value='api';await $('provider').fire('change');
  assert.equal($('model').value,'');assert.equal($('run').disabled,true);assert.equal($('model').disabled,true);
  agy.resolve(json({status:connected('agy')}));await flush();assert.equal($('model').value,'api-real');assert.equal($('run').disabled,false);
  const message=$('status').textContent;chatgpt.resolve(json({status:connected('chatgpt')}));await flush();assert.equal($('model').value,'api-real');assert.equal($('status').textContent,message);
});

test('a discovery failure leaves no old-provider model available and cannot submit a job',async t=>{
  const {container,$}=dom(t);let posts=0;
  t.mock.method(globalThis,'fetch',(url,options)=>{if(url.endsWith('/settings'))return Promise.resolve(json({settings}));if(url.includes('/chatgpt/'))return Promise.resolve(json({status:connected('chatgpt')}));if(url.includes('/api/'))return Promise.reject(Error('offline'));posts++;return Promise.resolve(json({}));});
  const panel=mountAIResearch(container);t.after(()=>panel.destroy());await flush();$('provider').value='api';await $('provider').fire('change');await flush();
  assert.equal($('model').value,'');assert.equal($('run').disabled,true);assert.match($('status').textContent,/offline/);$('prompt').value='Question';await $('run').fire('click');assert.equal(posts,0);
});

test('research captures provider/model before context loading and clears old output while running',async t=>{
  const {container,$}=dom(t),context=defer();let submitted,saved;
  t.mock.method(globalThis,'fetch',(url,options)=>{if(url.endsWith('/settings'))return Promise.resolve(json({settings:{...settings,provider:'api'}}));if(url.includes('/status'))return Promise.resolve(json({status:connected('agy')}));if(url.endsWith('/jobs')){submitted=JSON.parse(options.body);return Promise.resolve(json({job:{id:'job-1',state:'running'}}));}return Promise.resolve(json({job:{state:'completed',result:{provider:'api',model:'api-real',text:'actual new response',generatedAt:'2026-12-04T17:00:00Z'}}}));});
  const panel=mountAIResearch(container,{getContext:()=>context.promise,onSave:value=>saved=value});t.after(()=>panel.destroy());await flush();
  $('answer').textContent='old response';$('meta').hidden=false;$('prompt').value='Captured question';const run=$('run').fire('click');
  assert.equal($('answer').textContent,'');assert.equal($('meta').hidden,true);assert.equal($('provider').disabled,true);assert.equal($('model').disabled,true);assert.equal($('cancel').hidden,false);
  // A programmatic UI/config update must not change an admitted request either.
  $('provider').value='chatgpt';$('model').value='wrong-model';$('prompt').value='changed';
  context.resolve({timeframe:'1h',snapshots:{btc:{source:{name:'Verified provider',symbol:'BTC'},asOf:1700000000}}});await run;
  assert.equal(submitted.provider,'api');assert.equal(submitted.model,'api-real');assert.equal(submitted.prompt,'Captured question');assert.equal($('answer').textContent,'actual new response');
  await $('save').fire('click');assert.equal(saved.body,'actual new response');assert.equal(saved.question,'Captured question');assert.equal(saved.sources[0].label,'Verified provider');
});

test('cancelling while context is loading prevents a later AI submission',async t=>{
  const {container,$}=dom(t),context=defer();let posts=0,signal;
  t.mock.method(globalThis,'fetch',(url,options)=>{if(options.method==='POST')posts++;return Promise.resolve(url.endsWith('/settings')?json({settings}):json({status:connected('chatgpt')}));});
  const panel=mountAIResearch(container,{getContext:options=>{signal=options.signal;return context.promise;}});t.after(()=>panel.destroy());await flush();$('prompt').value='Question';const run=$('run').fire('click');assert.equal($('cancel').hidden,false);
  await $('cancel').fire('click');assert.equal(signal.aborted,true);context.resolve({snapshots:{}});await run;assert.equal(posts,0);assert.match($('status').textContent,/取消/);
});

test('destroying during an in-flight create request cancels the admitted backend job once its ID arrives',async t=>{
  const {container,$}=dom(t),create=defer();const cancelled=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{if(options.method==='DELETE'){cancelled.push(url);return Promise.resolve(json({job:{state:'cancelled'}}));}if(options.method==='POST')return create.promise;return Promise.resolve(url.endsWith('/settings')?json({settings}):json({status:connected('chatgpt')}));});
  const panel=mountAIResearch(container,{getContext:()=>({})});await flush();$('prompt').value='Question';const run=$('run').fire('click');await flush();panel.destroy();create.resolve(json({job:{id:'late-job'}}));await run;assert.deepEqual(cancelled,['/api/ai/jobs/late-job']);
});

test('saving a result admits one write, disables repeat saves, and permits retry after failure',async t=>{
  const {container,$}=dom(t),save=defer();let writes=0;
  t.mock.method(globalThis,'fetch',(url,options)=>Promise.resolve(url.endsWith('/settings')?json({settings}):url.includes('/status')?json({status:connected('chatgpt')}):options.method==='POST'?json({job:{id:'save-job'}}):json({job:{state:'completed',result:{text:'Saved answer',provider:'chatgpt',model:'chatgpt-real',generatedAt:'2026-12-04T17:00:00Z'}}})));
  const panel=mountAIResearch(container,{onSave:()=>{writes++;return writes===1?save.promise:Promise.resolve();}});t.after(()=>panel.destroy());await flush();$('prompt').value='Question';await $('run').fire('click');
  const first=$('save').fire('click');await $('save').fire('click');assert.equal(writes,1);assert.equal($('save').disabled,true);
  save.reject(Error('temporary save error'));await first;assert.equal($('save').disabled,false);await $('save').fire('click');assert.equal(writes,2);assert.equal($('save').disabled,true);await $('save').fire('click');assert.equal(writes,2);
});

test('shared settings discard stale model results when provider changes',async t=>{
 const {container,$}=dom(t),models=defer();
 t.mock.method(globalThis,'fetch',url=>url.endsWith('/settings')?Promise.resolve(json({settings})):models.promise);
 const panel=mountAISettings(container);t.after(()=>panel.destroy());await flush();
 const work=$('models').fire('click');await flush();$('provider').value='api';await $('provider').fire('change');
 models.resolve(json({models:[{id:'chatgpt-real'}]}));await work;
 assert.equal($('model').value,'api-real');assert.equal($('model-list').children.some(item=>item.value==='chatgpt-real'),false);
});

test('closing settings while discovery is pending prevents a late connection update',async t=>{
  const {container,$}=dom(t),status=defer();
  t.mock.method(globalThis,'fetch',url=>url.endsWith('/settings')?Promise.resolve(json({settings})):status.promise);
  const panel=mountAISettings(container);await flush();const previous=$('status').textContent;panel.destroy();status.resolve(json({status:connected('chatgpt')}));await flush();assert.equal($('status').textContent,previous);
});

test('failed interval research retries the same captured selection until explicitly cleared',async t=>{
  const {container,$}=dom(t),submitted=[];let currentContexts=0;
  t.mock.method(globalThis,'fetch',(url,options)=>Promise.resolve(url.endsWith('/settings')?json({settings}):url.includes('/status')?json({status:connected('chatgpt')}):options.method==='POST'?(submitted.push(JSON.parse(options.body)),json({job:{id:'range-retry'}})):json({job:{state:'failed',error:{message:'temporary failure'}}})));
  const panel=mountAIResearch(container,{getContext:()=>{currentContexts++;return {kind:'workspace'};}});t.after(()=>panel.destroy());await flush();
  const selection={kind:'chart-range',drawingId:'range-original',selection:{symbol:'BTCUSDT',from:100,to:200},observations:[]};await panel.runSelection(selection);assert.equal(submitted[0].context.drawingId,'range-original');
  await $('run').fire('click');assert.equal(submitted[1].context.drawingId,'range-original');assert.equal(currentContexts,0);
  await $('clear-range').fire('click');await $('run').fire('click');assert.equal(submitted[2].context.kind,'workspace');assert.equal(currentContexts,1);
});

test('Agent dialog persists only the step limit and accepts zero',async t=>{
 const {container,$}=dom(t),patches=[];
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
   if(opts.method==='PATCH')patches.push(JSON.parse(opts.body));
   return json({settings:{...settings,agentMaxSteps:0}});
 });
 const panel=mountAISettings(container);t.after(()=>panel.destroy());await flush();
 $('agent-limit').focus=()=>{};$('agent-dialog').close=()=>{};$('agent-dialog').showModal=()=>{};
 await $('agent-options').fire('click');assert.equal($('agent-limit').value,'0');
 for(const n of ['-1','1.5','7','0']){
  $('agent-limit').value=n;await $('agent-apply').fire('click');
 }
 assert.deepEqual(patches,[{agentMaxSteps:7},{agentMaxSteps:0}]);
});

test('research panel commits an event while running and preserves it on cancel',async t=>{
 const {container,$}=dom(t),writes=[],first=defer();let cancelled=false;
 const oldDoc=globalThis.document;globalThis.document={createElement:()=>Object.assign(new Element(),{style:{}})};
 t.after(()=>{globalThis.document=oldDoc;});
 $('events').append=node=>$('events').children.push(node);
 const partial={provider:'chatgpt',model:'demo',text:'partial',generatedAt:new Date().toISOString(),agent:{steps:1,stopReason:'running'},
 events:[{id:'e',title:'release',time:150,sources:[{url:'https://issuer.example/news'}]}]};
 t.mock.method(globalThis,'fetch',async(url,o)=>{
  if(url.endsWith('settings'))return json({settings});
  if(url.includes('status'))return json({status:connected('chatgpt')});
  if(o.method==='POST')return json({job:{id:'streaming'}});
  if(o.method==='DELETE')cancelled=true;
  return json({job:{state:cancelled?'cancelled':'running',revision:1,partial,error:{message:'研究已取消'}}});
 });
 const panel=mountAIResearch(container,{onResult:value=>{writes.push(value);first.resolve();}});
 t.after(()=>panel.destroy());await flush();
 const finished=panel.runSelection({kind:'chart-range',selection:{symbol:'DEMO',from:100,to:200},anchorBars:[{time:100,close:11}],drawingId:'range',drawingScope:'scope'});
 await first.promise;assert.equal(panel.busy,true);assert.equal(writes.length,1);assert.equal(writes[0].events[0].price,11);
 await $('cancel').fire('click');await finished;
 assert.equal(writes.length,2);assert.equal(writes.at(-1).agent.stopReason,'cancelled');assert.equal(writes.at(-1).events.length,1);
});
