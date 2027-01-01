import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMobileAIResponse} from '../prototype/mobile-ai.js';
import {webEvidence,webResult,webRequest} from '../range-web.mjs';
const url='https://issuer.example/update';
const search={id:'w',type:'web_search_call',status:'completed',action:{type:'open_page',url}};
const part={type:'output_text',text:'final',annotations:[{type:'url_citation',url}]};
const message={id:'m',type:'message',status:'completed',phase:'final_answer',content:[part]};
const done=(output_index,item)=>({type:'response.output_item.done',output_index,item});
const end=(output=[])=>({type:'response.completed',response:{status:'completed',output}});
const data=rows=>rows.map(r=>'data: '+JSON.stringify(r)+'\r\n\r\n').join('')+'data: [DONE]\n\n';
const parse=(rows,cb)=>parseMobileAIResponse(data(rows),'sse',cb);
test('the coverage note distinguishes missing web traces from out-of-range dates',()=>{
 const selection={from:1735689600,to:1736294400};
 const source={url,title:'notice',publishedAt:'2025-02-01',precision:'date',excerpt:'release'};
 const event={title:'notice',description:'release',relevance:'test',sourceIds:[],verifiedSources:[source]};
 const unseen={...event,verifiedSources:[{...source,url:'https://issuer.example/other',publishedAt:'2025-01-05'}]};
 const body=JSON.stringify({summary:'results',events:[event,unseen],unexplained:[]});
 const value=webResult({output:[search]},body,{selection,drawingId:'sample'});
 assert.equal(value.events.length,0);
 assert.match(value.text,/1 条候选事件的链接/);
 assert.match(webRequest({selection},'test','demo',true).input[0].content,/每次 open 只传一个/);
});
test('a date-only source must not be rendered as a midnight timestamp',()=>{
 const selection={from:1735689600,to:1736294400};
 const source={url,title:'notice',publishedAt:'2025-01-03',precision:'date',excerpt:'release'};
 const event={title:'notice',description:'release',relevance:'test',sourceIds:[],verifiedSources:[source]};
 const body=JSON.stringify({summary:'results',events:[event],unexplained:[]});
 const value=webResult({output:[search]},body,{selection,drawingId:'sample'});
 assert.equal(value.events.length,1);
 assert.match(value.text,/报道日期：2025-01-03（时刻未知）/);
 assert.doesNotMatch(value.text,/T00:00/);
 assert.match(value.text,/打开 1 个不同网址/);
});
test('native search does not use prices after the right edge of the chart',()=>{
 const selection={timeframe:'1d',from:0,to:173000};
 const bars=[0,86400,172800].map((time,i)=>({time,open:100,high:107,low:95,close:i===2?987654:101}));
 const brief={selection,observations:[{bars,stats:{close:987654}}],waves:[{endPrice:987654}]};
 const prompt=()=>webRequest(brief,'research','model',true).input[0].content;
 assert.doesNotMatch(prompt(),/987654/);
 assert.match(prompt(),/"count":2/);
 assert.match(prompt(),/"to":173000/);
 selection.to=259200;
 assert.match(prompt(),/987654/);
});
test('hosted web evidence and final message survive an empty or partial terminal output',()=>{
 for(const output of [[],[message],[search],[search,message]]){
  let record;
  const result=parse([done(1,search),done(3,message),end(output)],v=>record=v);
  assert.equal(result.text,'final');
  assert.equal(record.output.length,2);
  assert.equal(webEvidence(record).opened.has(url),true);
  assert.equal(webEvidence(record).cited.has(url),true);
 }
});
test('final answer is isolated from intermediate text, reasoning and duplicate receipts',()=>{
 const interim={...message,id:'a',phase:'commentary',content:[{...part,text:'interim'}]};
 assert.equal(parse([done(0,interim),done(1,message),end([interim,message])]).text,'final');
 assert.throws(()=>parse([done(0,interim),end()]));
});
test('completed content parts are ordered with the corresponding citations',()=>{
 const events=[{type:'response.output_text.done',output_index:3,content_index:1,item_id:'m',text:'end'},
 {type:'response.content_part.done',output_index:3,content_index:0,item_id:'m',part}];
 let record;assert.equal(parse([...events,end()],v=>record=v).text,'final\nend');
 assert.equal(webEvidence(record).cited.has(url),true);
 assert.throws(()=>parse([...events,{...events[0],item_id:'other'},end()]));
});
test('interrupted, incomplete and partial-only streams never yield events',()=>{
 for(const rows of [[done(0,message)],[done(0,message),{type:'response.failed'},end()],[done(0,message),{type:'response.completed',response:{status:'incomplete'}}],[{type:'response.output_text.delta',delta:'not complete'},end()],[done(0,{...message,status:'incomplete'}),end()]])assert.throws(()=>parse(rows));
});
