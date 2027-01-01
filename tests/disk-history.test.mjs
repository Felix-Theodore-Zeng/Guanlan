import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,renameSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import {setAccountContext} from '../account-context.mjs';
import {createCapturedMarketStore} from '../market-data/captured-store.mjs';
import {publicFile,refreshPublic} from '../market-data/public-bars.mjs';

const root=mkdtempSync(path.join(os.tmpdir(),'history-fixture-'));
const folder=path.join(root,'accounts','demo');
const directory=path.join(folder,'captured');
mkdirSync(directory,{recursive:true});
const file=path.join(directory,'history.v5.sqlite');
const v1=path.join(directory,'captured.vault.json');
const ctx={dataKey:randomBytes(32),descriptor:{id:'fixture'},directory:folder};
setAccountContext(ctx);
const open=(diskHistory=true)=>createCapturedMarketStore({directory,diskHistory,nowSeconds:()=>12345});
const symbol='PRIVATE-É-商品',spot='BTCUSDT',start=1704067200;
const bar=i=>({time:i,open:i+1,high:i+10,low:i,close:i+2,volume:i%2?0:null});
const snapshot=(bars,provider='sample',basis='raw',fetchedAt=11)=>({
  asset:'selected-private',timeframe:'1h',source:{id:provider,symbol,priceBasis:{id:basis,verified:true}},bars,fetchedAt
});
const spotSnapshot={source:{id:'binance',symbol:spot,access:'public',priceBasis:{verified:true,id:'not_applicable-none'}},
  bars:[{time:start,open:1,high:4,low:1,close:2,volume:12}],asset:'private-list',timeframe:'1h',fetchedAt:200};
const data=db=>[db.summary(),db.queryBars({symbol,provider:'sample',basis:'raw',limit:50000}),
  db.queryBars({symbol:spot}),db.queryTicks({limit:10000}),db.queryTicks({symbol,limit:31}),db.exportTicksCsv(symbol)];
const batch=Array.from({length:1300},(_,i)=>bar(100+i*2));
let db,baseline;
test.after(()=>{db?.close();rmSync(root,{force:true,recursive:true});});

test('damaged legacy input is retained and a corrected retry is possible',()=>{
  writeFileSync(v1,'{}');
  assert.throws(()=>open());
  assert.equal(readFileSync(v1,'utf8'),'{}');
  renameSync(v1,v1+'.invalid');
});
test('v1 -> private v5 preserves all bars, quote ids, CSV, order, nulls and basis boundaries',async()=>{
  await refreshPublic(publicFile(root),{request:url=>[[start*1000,1,4,1,2,12,(start+(url.includes('interval=1h')?3600:86400))*1000-1]]});
  db=open(false);
  db.recordBars(snapshot(batch));
  db.recordBars(snapshot([bar(1)],'other'));
  db.recordBars(snapshot([bar(1)],'sample','split'));
  db.recordBars(spotSnapshot);
  for(let i=0;i<610;i++)db.recordTick({provider:'s',symbol:i%7?symbol:'TEST',price:i+1,time:i%2?i:null,volume:i%5?0:null});
  baseline=data(db);db.close();
  const old=readFileSync(v1);
  db=open();
  assert.deepEqual(data(db),baseline);
  assert.throws(()=>db.queryBars({symbol}),/provider/);
  assert.equal(db.historyMetrics().shared,0);
  assert.deepEqual(readFileSync(v1),old);
  db.close();
});
test('index-only unlock and summary, bounded reads and changed-page writes',()=>{
  db=open();
  assert.deepEqual(db.summary(),baseline[0]);
  assert.equal(db.historyMetrics().reads,0);
  assert.deepEqual(db.queryBars({symbol,provider:'sample',basis:'raw',limit:7}),baseline[1].slice(-7));
  assert.equal(db.historyMetrics().reads,1);
  db.recordBars(snapshot(batch,'sample','raw',13));
  assert.equal(db.historyMetrics().writes,0);
  db.recordBars(snapshot([{...batch.at(-1),close:777}],'sample','raw',14));
  assert.equal(db.historyMetrics().writes,1);
  assert.equal(db.queryBars({symbol,provider:'sample',basis:'raw',limit:1})[0].close,777);
  db.close();
});
test('multiple backfills, insertions, duplicates and filtered ticks agree with the SQL reference',()=>{
  const reference=open(false);
  db=open();
  try {
    reference.recordBars(snapshot(batch,'sample','raw',13));
    reference.recordBars(snapshot([{...batch.at(-1),close:777}],'sample','raw',14));
    for(let j=0;j<7;j++){
      const w=snapshot(Array.from({length:184},(_,i)=>bar((j*769+i*41)%3407)),'sample','raw',j);
      w.bars.push({...w.bars[10],close:77});
      assert.equal(db.recordBars(w),reference.recordBars(w));
    }
    for(let i=0;i<336;i++) {
      const q={provider:'s',symbol:i%3?symbol:'other',price:i+3,time:i};
      assert.equal(db.recordTick(q),reference.recordTick(q));
      assert.equal(db.recordTick(q),false);
    }
    assert.deepEqual(data(db),data(reference));
  } finally {reference.close();db.close();}
});
test('only exact eligible new rows reference public versions; private metadata never enters the pool',async()=>{
  db=open();
  db.recordBars(spotSnapshot);
  assert.equal(db.historyMetrics().shared,0);
  db.recordBars(spotSnapshot,true);
  assert.equal(db.historyMetrics().shared,1);
  assert.deepEqual(db.queryBars({symbol:spot}),baseline[2]);
  db.recordTick({symbol:'after-idle',price:9});
  await wait(1250);
  const concurrent=open();
  try {assert.equal(concurrent.queryTicks({symbol:'after-idle'}).length,1);}
  finally {concurrent.close();}
  for (const f of [file,publicFile(root)]) for (const secret of [symbol,'private-list','selected-private','after-idle'])
    assert.equal(readFileSync(f).includes(secret),false);
  db.close();
});
test('an aborted SQL transaction cannot partially advance the catalog or the latest bar',()=>{
  db=open(); const before=data(db);
  const sql=new DatabaseSync(file);
  sql.exec("CREATE TRIGGER injected BEFORE INSERT ON catalog WHEN NEW.id=0 BEGIN SELECT RAISE(ABORT,'injected'); END");
  try {
    assert.throws(()=>db.recordBars(snapshot([bar(5000)])),/injected/);
    assert.deepEqual(data(db),before);
  } finally {sql.exec('DROP TRIGGER injected');sql.close();db.close();}
});
test('reverse export includes post-upgrade history and exact public values; independent offline v1 restore',()=>{
  db=open();
  db.recordTick({symbol,price:988,time:991});
  db.recordBars(snapshot([bar(5000)]));
  baseline=data(db);db.exportLegacy();db.close();
  db=open(false);
  assert.deepEqual(data(db),baseline);
  db.close();
});
test('missing public history cannot silently change prices; unrelated private queries still work',()=>{
  const f=publicFile(root);
  renameSync(f,f+'.offline');
  try {
    db=open();
    assert.throws(()=>db.queryBars({symbol:spot}),/公共行情/);
    assert.deepEqual(db.queryBars({symbol,provider:'sample',basis:'raw',limit:50000}),baseline[1]);
    const prev=readFileSync(v1);
    assert.throws(()=>db.exportLegacy(),/公共行情/);
    assert.deepEqual(readFileSync(v1),prev);
    db.close();
  } finally {renameSync(f+'.offline',f);}
});
test('missing database, wrong account and changed ciphertext fail closed',()=>{
  renameSync(file,file+'.offline');
  assert.throws(()=>open());
  renameSync(file+'.offline',file);
  ctx.descriptor.id='different';
  assert.throws(()=>open());
  ctx.descriptor.id='fixture';
  const sql=new DatabaseSync(file);
  sql.exec("UPDATE payload SET value=(SELECT value FROM payload WHERE id=2) WHERE id=1");
  sql.close();
  db=open();
  assert.throws(()=>db.queryBars({symbol,provider:'sample',basis:'raw',limit:50000}));
  db.close();
});
