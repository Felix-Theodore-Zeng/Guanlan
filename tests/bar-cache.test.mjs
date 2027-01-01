import test from 'node:test';
import assert from 'node:assert/strict';
import {createBarCache,estimateBarBytes} from '../market-data/bar-cache.mjs';
import {fetchMarketBars,marketCacheStats,setCapturedMarketStore,clearMarketCache} from '../market-data.mjs';

const date=Date.parse('2026-03-17T12:00:00Z');
const make=(id='binance',n=2)=>({bars:Array(n).fill({close:22}),source:{id,priceBasis:{checkedDate:'2026-03-17',timezone:'UTC'}}});
function fixture(t,opts={}){
  t.mock.timers.enable({apis:['Date','setInterval'],now:date});
  const c=createBarCache({mode:'enforce',budgetMiB:8,sweep:true,...opts});
  t.after(c.clear);
  return c;
}
for(const [source,historical,ttl] of [['binance',false,1000],['yahoo',true,60000],['eastmoney',false,30000],['eastmoney',true,300000]]){
  test('absolute TTL and idle expiry '+source+' '+ttl,t=>{
    const c=fixture(t);
    c.set('a',make(source),historical);
    assert.equal(c.stats().scheduled,true);
    t.mock.timers.tick(ttl-1);
    assert.ok(c.get('a'));
    t.mock.timers.tick(1);
    assert.equal(c.get('a'),undefined);
    t.mock.timers.tick(5000);
    assert.equal(c.stats().size,0);
    assert.equal(c.stats().scheduled,false);
    assert.equal(c.stats().bytes,0);
  });
}
test('refresh changes and market date are evaluated at read time',t=>{
  let seconds=1;
  const c=fixture(t,{refreshSeconds:()=>seconds});
  c.set('a',make());
  t.mock.timers.tick(800);
  assert.equal(c.get('a'),undefined);
  seconds=30;
  assert.ok(c.get('a'));
  t.mock.timers.tick(200);
  assert.equal(c.get('a'),undefined);
  t.mock.timers.setTime(Date.parse('2026-03-17T14:59:59Z'));
  const item=make('yahoo');item.source.priceBasis.timezone='Asia/Tokyo';
  c.set('date',item);
  assert.ok(c.get('date'));
  t.mock.timers.tick(1000);
  assert.equal(c.get('date'),undefined);
  t.mock.timers.tick(5000);
  assert.equal(c.stats().size,0);
});
test('256 entry cap and recently accessed keys survive oldest eviction',t=>{
  const c=fixture(t);
  for(let i=0;i<256;i++)c.set(String(i),make());
  assert.ok(c.get('0'));
  c.set('256',make());
  assert.ok(c.get('0'));
  assert.equal(c.get('1'),undefined);
  assert.equal(c.stats().size,256);
  c.clear();
  assert.equal(c.stats().bytes,0);
  assert.equal(c.stats().tracked,0);
  assert.equal(c.stats().scheduled,false);
});
for(const budgetMiB of [8,12,16]){
  test('estimated weight trims to 75% and preserves the hot key at '+budgetMiB+' MiB',t=>{
    const c=fixture(t,{budgetMiB});
    const v=make('yahoo',1000);
    c.set('hot',v);
    for(let i=0;i<100;i++){
      assert.deepEqual(c.get('hot'),v);
      c.set(i+'',v);
      const s=c.stats();
      assert.ok(s.bytes<=s.limit);
      if(s.evictions)break;
    }
    assert.ok(c.stats().evictions>0);
    assert.ok(c.stats().bytes<=budgetMiB*0.75*1048576);
    assert.deepEqual(c.get('hot'),v);
    assert.equal(c.get('0'),undefined);
    const k=make('yahoo');
    const prior=c.stats().bytes;
    c.set('hot',k);
    assert.equal(c.stats().bytes,prior-estimateBarBytes('hot',v)+estimateBarBytes('hot',k));
    c.set('hot',k);
    assert.equal(c.stats().bytes,prior-estimateBarBytes('hot',v)+estimateBarBytes('hot',k));
  });
}
test('one large valid value can occupy the budget, oversize refresh and cyclic metadata never leave stale hits',t=>{
  const c=fixture(t);
  c.set('a',make());
  const big={...make(),label:'x'.repeat(3500000)};
  c.set('a',big);
  assert.deepEqual(c.get('a'),big);
  c.set('a',{...make(),label:'x'.repeat(4300000)});
  assert.equal(c.get('a'),undefined);
  const invalid=make();invalid.meta=invalid;
  c.set('a',invalid);
  assert.equal(c.stats().bypassed,2);
  assert.equal(c.stats().size,0);
  assert.equal(c.stats().bytes,0);
});
test('sweep and budget are independent, shadow misses leave the response available',t=>{
  const c=fixture(t,{mode:'observe',sweep:false});
  for(let i=0;i<60;i++)c.set(String(i),make('yahoo',1000));
  assert.ok(c.stats().evictions>0);
  assert.ok(c.get('0'));
  assert.equal(c.stats().shadowMisses,1);
  assert.equal(c.stats().scheduled,false);
  assert.equal(c.stats().size,60);
  const legacy=createBarCache({mode:'off',sweep:false});
  for(let i=0;i<256;i++)legacy.set(String(i),make());
  assert.ok(legacy.get('0'));
  legacy.set('256',make());
  assert.equal(legacy.get('0'),undefined);
  assert.equal(legacy.stats().bytes,0);
  legacy.clear();
});
test('under pressure remove expired values before valid entries even if valid entries are older',t=>{
  const c=fixture(t);
  c.set('important',make('yahoo',1000));
  for(let i=0;i<38;i++)c.set(String(i),make('binance',1000));
  t.mock.timers.tick(1500);
  for(let i=0;i<3;i++)c.set('new'+i,make('binance',1000));
  assert.ok(c.get('important'));
  assert.equal(c.stats().expired,38);
  assert.equal(c.stats().size,4);
});
test('per-account cache clear never touches a different instance',t=>{
  const c=fixture(t),other=createBarCache({mode:'enforce',sweep:true});
  c.set('x',make());other.set('x',make('yahoo'));c.clear();
  assert.equal(other.get('x').source.id,'yahoo');
  other.clear();
});

function series(n){
  const item=make('yahoo');
  item.bars=Array.from({length:n},(_,i)=>({
    time:1700000000+i*60,open:i?123.000000002:-0,high:1234.567890123,
    low:0,close:88.09123456789,volume:i%3===0?null:i%3===1?0:1234.125,
  }));
  return item;
}

for(const length of [63,64,65,1000]){
  test('exact OHLCV copy across packing boundary '+length,t=>{
    const c=fixture(t),item=series(length);
    c.set('prices',item);
    const copy=c.get('prices');
    assert.deepEqual(copy,item);
    copy.source.priceBasis.checkedDate='changed';
    copy.bars[0].volume=50;
    assert.deepEqual(c.get('prices'),item);
    if(length>=64)assert.ok(c.stats().bytes<estimateBarBytes('prices',item));
  });
}

test('nonstandard provider fields survive fallback to the object representation',t=>{
  const c=fixture(t),item=series(120);
  item.bars[91].label='可选字段';
  c.set('prices',item);
  assert.deepEqual(c.get('prices'),item);
  assert.equal(c.stats().bytes,estimateBarBytes('prices',item));
});

test('16 MiB holds 256 full standard chart pages until TTL without losing offline hits',t=>{
  const c=fixture(t,{budgetMiB:16});
  const data=series(1000);
  for(let i=0;i<256;i++)c.set('series'+i,data);
  assert.equal(c.stats().evictions,0);
  assert.equal(c.stats().size,256);
  assert.ok(c.stats().bytes<16*1048576);
  for(let i=255;i>=0;i--)assert.equal(c.get('series'+i).bars.length,1000);
  t.mock.timers.tick(65000);
  assert.equal(c.stats().size,0);
  assert.equal(c.stats().bytes,0);
});

test('expired idle cleanup does not prevent reuse of concurrent upstream results',async t=>{
  const original=globalThis.fetch;
  clearMarketCache();
  t.mock.timers.enable({apis:['Date','setInterval'],now:date});
  t.after(()=>{globalThis.fetch=original;clearMarketCache();});
  let unblock,requests=0;
  const gate=new Promise(resolve=>{unblock=resolve;});
  globalThis.fetch=async raw=>{
    if(!String(raw).includes('klines'))return Response.json({lastPrice:1,closeTime:1700003600000});
    requests++;
    if(requests===2)await gate;
    return Response.json([[1700000000000,1,3,1,2,2],[1700003600000,2,3,2,3,3]]);
  };
  const req={asset:'btc',timeframe:'1h',source:'binance',limit:2};
  await fetchMarketBars(req);
  const a=fetchMarketBars({...req,force:true});
  t.mock.timers.tick(6000);
  const b=fetchMarketBars(req);
  unblock();
  assert.deepEqual(await a,await b);
  assert.equal(requests,2);
  assert.equal(marketCacheStats().size,1);
});
test('same-key join, defensive copy, forced refresh and capture remain independent of cleanup',async t=>{
  const original=globalThis.fetch;
  clearMarketCache();
  let count=0,records=0;
  setCapturedMarketStore({recordBars(){records++;}});
  t.after(()=>{globalThis.fetch=original;clearMarketCache();setCapturedMarketStore(null);});
  globalThis.fetch=async raw=>{
    if(!String(raw).includes('klines'))return Response.json({lastPrice:5,closeTime:1700003600000});
    const p=++count;
    return Response.json([[1700000000000,p,p+1,p,p,3],[1700003600000,p,p+1,p,p,4]]);
  };
  const req={asset:'btc',timeframe:'1h',source:'binance',limit:2};
  const [a,b]=await Promise.all([fetchMarketBars(req),fetchMarketBars(req)]);
  a.bars[0].open=999;
  assert.equal(b.bars[0].open,1);
  assert.equal((await fetchMarketBars(req)).bars[0].open,1);
  assert.equal((await fetchMarketBars({...req,force:true})).bars[0].open,2);
  assert.equal((await fetchMarketBars(req)).bars[0].open,2);
  assert.equal(records,2);
  assert.equal(count,2);
  assert.equal(marketCacheStats().size,1);
});
