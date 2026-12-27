import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {quoteChange,watchChangeDisplay} from '../prototype/quote-change.js';
import {sortWatchItems} from '../prototype/watch-sort.js';
const source=readFileSync(new URL('../prototype/app.js',import.meta.url),'utf8');
function setup(){
 const snapshots=new Map();let mode='source';
 const context=vm.createContext({quoteChange,readInteraction:()=>({changeBasis:mode}),getSnapshot:(id,tf,provider)=>snapshots.get(`${id}:${provider}`)});
 for(const name of ['dailySnapshot','displayQuote','watchSortValue']){
   const start=source.indexOf(`function ${name}(`),end=source.indexOf('\nfunction ',start+1);
   vm.runInContext(source.slice(start,end),context);
 }
 return {context,snapshots,setMode:value=>mode=value};
}
const time=Date.UTC(2026,11,7)/1000;
const asset=(id,price,change)=>({id,price,change,quoteChange:price*change/(100+change),quoteTime:time+300,quoteProvider:'binance',quoteSymbol:id});
const daily=(id,previous)=>({source:{id:'binance',symbol:id},bars:[{time:time-86400,close:previous},{time,close:previous+1}]});
test('actual watchlist sorting follows the selected basis including switching back',()=>{
 const {context,snapshots,setMode}=setup(),a=asset('A',110,50),b=asset('B',150,1);
 snapshots.set('A:binance',daily('A',100));snapshots.set('B:binance',daily('B',100));
 const order=()=>sortWatchItems([a,b],{key:'change',dir:'desc'},context.watchSortValue).map(x=>x.id);
 assert.deepEqual(order(),['A','B']);setMode('day');assert.deepEqual(order(),['B','A']);
 const value=context.displayQuote(a);assert.equal(value.percent,10);assert.equal(value.change,10);assert.equal(value.price,110);
 setMode('source');assert.deepEqual(order(),['A','B']);assert.equal(context.displayQuote(a).percent,50);
});
test('chart and detail use their own quote, not the latest asset price from another source',()=>{
 const {context,snapshots,setMode}=setup(),a=asset('A',950,50);setMode('day');
 const s={source:{id:'yahoo',symbol:'AUSD'},quote:{provider:'yahoo',price:200,time:time+300,change:5,changePercent:2.5}};
 snapshots.set('A:yahoo',{source:s.source,bars:[{time:time-86400,close:190},{time,close:200}]});
 assert.equal(context.displayQuote(a,s).price,200);assert.equal(context.displayQuote(a,s).change,10);
 snapshots.set('A:yahoo',daily('A',100));assert.equal(context.displayQuote(a,s).percent,null,'foreign source is never a fallback');
});
test('watchlist missing percentages have a visible neutral placeholder on live refresh',()=>{
 const context=vm.createContext({});
 vm.runInContext(source.match(/^const tone = .*$/m)[0],context);
 for(const value of [null,undefined,NaN,Infinity,-Infinity]){
  context.value=value;
  assert.equal(vm.runInContext('tone(value)',context),'');
  assert.deepEqual(watchChangeDisplay(value),{text:'—',tone:''});
 }
 assert.equal(vm.runInContext('tone(0)',context),'positive');
});
test('watchlist badges match the displayed direction without rounding the sort value',()=>{
 for(const value of [0,-0,0.0049,-0.0049])assert.deepEqual(watchChangeDisplay(value),{text:'0.00%',tone:''});
 assert.deepEqual(watchChangeDisplay(0.005),{text:'0.01%',tone:'positive'});
 assert.deepEqual(watchChangeDisplay(-0.005),{text:'-0.01%',tone:'negative'});
 assert.deepEqual(watchChangeDisplay(-1.021),{text:'-1.02%',tone:'negative'});
 const {context}=setup();
 const small=[asset('A',100,-0.004),asset('B',100,0.003)];
 const order=sortWatchItems(small,{key:'change',dir:'desc'},context.watchSortValue);
 assert.deepEqual(order.map(a=>a.id),['B','A']);
});
