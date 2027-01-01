import test from 'node:test';
import assert from 'node:assert/strict';
import {createMobileAI} from '../prototype/mobile-ai.js';
import {webResult,webRequest} from '../range-web.mjs';
import {anchorEvent} from '../prototype/news-annotations.js';
import {placeEvents} from '../prototype/event-layout.js';
const selection={symbol:'DEMO',from:1735689600,to:1736294400,timeframe:'1h'};
const context={kind:'chart-range',selection,drawingId:'internal-drawing',drawingScope:'do-not-send',waves:[],observations:[{source:{id:'exchange'},stats:{count:10}}]};
const url='https://issuer.example/notice',title='测试公司公告';
const event={title,description:'测试披露',relevance:'同期事件',sentiment:1,sourceIds:[],verifiedSources:[{url,title,publishedAt:'2025-01-02T15:00:00Z',precision:'second',excerpt:'公司公告'}]};
const json=events=>JSON.stringify({summary:'Test',events,unexplained:[]});
const answer={output:[{type:'web_search_call',status:'completed',action:{type:'search',sources:[{url}]}},{type:'web_search_call',status:'completed',action:{type:'open_page',url}},{type:'message',content:[{type:'output_text',text:json([event])}]}]};
test('web results must cite this run, no invented dates or price-only substitute',()=>{
 assert.equal(webResult({output:[answer.output[0]]},json([event]),context).events.length,0);
 assert.equal(webResult(answer,json([event,event]),context).events.length,1);
 for(const s of [{url:'https://other.example/unseen'},{publishedAt:'2025-01-02T20:00:00'},{publishedAt:'2025-02-30'},{publishedAt:'2024-12-01T00:00:00Z'}]){
  assert.equal(webResult(answer,json([{...event,verifiedSources:[{...event.verifiedSources[0],...s}]}]),context).events.length,0);
 }
 assert.equal(webRequest(context,'test','demo',true).input[0].content.includes('do-not-send'),false);
});
test('ChatGPT range job uses hosted search with streamed evidence and persistent drawing scope',async t=>{
 const owner={},calls=[];
 const ai=createMobileAI({owner:()=>owner,storage:{getItem:()=>null},chatgpt:{access:async()=>'fixture-only',close:async()=>{}},fetcher:async(u,o)=>{
  calls.push(JSON.parse(o.body));return new Response('data: '+JSON.stringify({type:'response.completed',response:answer})+'\n\n');
 }});
 t.after(()=>ai.close());
 const job=await ai.start({provider:'chatgpt',model:'test',prompt:'Explain',context});
 const done=await ai.wait(job.id);
 assert.equal(done.state,'completed',done.error?.message);
 assert.equal(calls[0].tools[0].type,'web_search');assert.equal(done.result.events.length,1);
 assert.equal(done.result.news.readMode,'native-web');assert.equal(done.result.events[0].drawingId,context.drawingId);
});
test('trade gaps pin to the next bar while source timestamps stay intact',()=>{
 const rows=[{time:100,high:4,low:1,close:3},{time:9000,high:8,low:3,close:4}];
 const point=anchorEvent({...event,time:5000},{selection,anchorBars:rows});
 assert.equal(point.price,8);assert.equal(point.time,5000);assert.equal(point.barTime,9000);
});
test('labels stay separated and in bounds on mobile and desktop',()=>{
 for(const width of [320,540,900]){
  const points=Array.from({length:8},(_,i)=>({id:i,x:width/2+i*4,y:152+i*3,side:i%2?1:-1,title:'测试公告第'+i+'项',badges:['A','B']}));
  const list=placeEvents(points,width,395);
  assert.equal(list.length,8);
  for(const a of list){
   assert(a.x>=0 && a.x+a.w<=width&&a.y>0&&a.y+a.h<=395);
   for(const b of list)if(a!==b)assert(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y);
  }
 }
});
