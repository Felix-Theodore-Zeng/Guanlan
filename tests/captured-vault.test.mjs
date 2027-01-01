import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {setAccountContext} from '../account-context.mjs';
import {createCapturedMarketStore} from '../market-data/captured-store.mjs';
import {readFileSync, writeFileSync, replaceVaultSync, replaceVaultChunksSync} from '../vault-files.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guanlan-checkpoint-'));
setAccountContext({directory:root, descriptor:{id:'checkpoint-fixture'}, dataKey:randomBytes(32)});
test.after(() => fs.rmSync(root,{recursive:true,force:true}));

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(root,'case-'));
  const file = path.join(directory, 'captured.vault.json');
  const open = () => createCapturedMarketStore({directory,nowSeconds:()=>1700000000});
  const db = open();
  t.after(() => db.close());
  return {file, db, open, read:()=>JSON.parse(readFileSync(file,'utf8'))};
}
const tick = {provider:'fixture',symbol:'SYNTHETIC',price:30,time:12};
const bar = {time:21,open:2,high:4,low:1,close:3,volume:12};
const source = {id:'fixture',symbol:'示例行情',priceBasis:{id:'raw',verified:true}};

for (const count of [0,1,127,128,129,255,256,257,511,512,513,1025]) {
  test('encrypted capture round trip across batch boundary '+count, t => {
    const {db,file,open,read}=fixture(t);
    const bars=Array.from({length:count},(_,time)=>({...bar,time}));
    assert.equal(db.recordBars({source,bars}),count);
    for(let i=0;i<513;i++)assert.equal(db.recordTick({...tick,time:i}),true);
    db.close();
    assert.ok(!fs.readFileSync(file,'utf8').includes(tick.symbol));
    if(process.platform!=='win32')assert.equal(fs.statSync(file).mode&0o777,0o600);
    const saved=read();
    assert.deepEqual(saved.captured_bars.map(b=>b.bar_time),bars.map(b=>b.time));
    assert.equal(saved.captured_ticks.length,513);
    const reopened=open();
    try {
      assert.equal(reopened.summary().totalBars,count);
      assert.equal(reopened.summary().totalTicks,513);
      if(count)assert.equal(reopened.queryBars({symbol:source.symbol,limit:1})[0].time,count-1);
      assert.equal(reopened.recordTick({...tick,time:900}),true);
    } finally {reopened.close();}
    const after=read();
    assert.deepEqual(after.captured_bars,saved.captured_bars);
    assert.deepEqual(after.captured_ticks.slice(0,513),saved.captured_ticks);
    assert.equal(after.captured_ticks[513].id,514);
  });
}

test('clean interval and rejected quotes do not rewrite a clean vault',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {db,file,read}=fixture(t);
  db.recordTick(tick);
  t.mock.timers.tick(29999);
  assert.ok(!fs.existsSync(file));
  t.mock.timers.tick(1);
  const bytes=fs.readFileSync(file);
  assert.equal(db.recordTick(tick),false);
  assert.equal(db.recordTick({...tick,price:0}),false);
  assert.equal(db.recordBars({source,bars:[{...bar,open:NaN}]}),0);
  t.mock.timers.tick(30000);
  assert.deepEqual(fs.readFileSync(file),bytes);
  db.recordBars({source,bars:[bar]});
  db.recordBars({source,bars:[{...bar,close:3.5}]});
  db.close();
  assert.equal(read().captured_bars[0].close,3.5);
  assert.equal(read().captured_ticks.length,1);
});

for (const operation of ['writeFileSync','fsyncSync','renameSync']) {
  test('failed '+operation+' preserves the last good snapshot and can be retried', t=>{
    t.mock.timers.enable({apis:['setInterval']});
    const {db,file,read}=fixture(t);
    db.recordTick(tick);
    t.mock.timers.tick(30000);
    const original=fs.readFileSync(file);
    const before=fs.readdirSync(path.dirname(file));
    db.recordTick({...tick,time:13});
    const fake=t.mock.method(fs,operation,()=>{throw Error('synthetic I/O failure');});
    syncBuiltinESMExports();
    const logged=t.mock.method(console,'error',()=>{});
    try {
      t.mock.timers.tick(30000);
      assert.equal(fake.mock.callCount(),1);
      assert.equal(logged.mock.callCount(),1);
      assert.deepEqual(fs.readFileSync(file),original);
      assert.deepEqual(fs.readdirSync(path.dirname(file)),before);
    } finally {fake.mock.restore();syncBuiltinESMExports();logged.mock.restore();}
    t.mock.timers.tick(30000);
    assert.equal(read().captured_ticks.length,2);
  });
}

test('old encrypted snapshot with reordered fields, provider and basis separation',t=>{
  const {file,open,db,read}=fixture(t);
  db.close();
  const base={provider:'example',symbol:'ABC',timeframe:'1h',asset_id:'A',basis:'raw',bar_time:100,open:2,high:4,low:1,close:3,volume:null,fetched_at:300};
  const reordered=Object.fromEntries(Object.entries({...base,basis:'split',close:4}).reverse());
  writeFileSync(file,JSON.stringify({captured_bars:[base,reordered,{...base,provider:'other'}],captured_ticks:[]}));
  const restored=open();
  try {
    assert.throws(()=>restored.queryBars({symbol:'ABC'}));
    assert.equal(restored.queryBars({symbol:'ABC',provider:'example',basis:'split'})[0].close,4);
    assert.equal(restored.summary().totalBars,3);
    restored.recordTick(tick);
  } finally {restored.close();}
  assert.equal(read().captured_bars.length,3);
});

test('damaged snapshot is never silently replaced and unrelated files are untouched',t=>{
  const {db,file,open}=fixture(t);
  db.recordTick(tick);db.close();
  const bytes=fs.readFileSync(file);
  const stale=file+'.unrelated.tmp';
  fs.writeFileSync(stale,'keep');
  fs.writeFileSync(file,bytes.subarray(0,30));
  assert.throws(open);
  assert.deepEqual(fs.readFileSync(file),bytes.subarray(0,30));
  fs.writeFileSync(file,bytes);
  const check=open();
  check.recordTick({...tick,time:14});check.close();
  assert.equal(fs.readFileSync(stale,'utf8'),'keep');
  assert.throws(()=>replaceVaultSync(path.resolve(root,'..','outside.json'),Buffer.from('test')),/路径/);
  assert.throws(()=>replaceVaultChunksSync(path.resolve(root,'..','outside.json'),[]),/路径/);
});

test('streaming keeps the v1 envelope and byte boundaries, including empty input',t=>{
  const {file}=fixture(t);
  const body=Buffer.from('中🌏é"\\'+String.fromCharCode(0)+'bar'.repeat(70));
  for (const length of [0,1,2,3,body.length-1,body.length]) {
    const bytes=body.subarray(0,length);
    replaceVaultSync(file,bytes);
    assert.deepEqual(readFileSync(file),bytes);
    function* pieces(){
      for(let i=0;i<length;i++)yield bytes.subarray(i,i+1);
    }
    replaceVaultChunksSync(file,pieces());
    const envelope=JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(envelope.format,'guanlan-file-v1');
    assert.deepEqual(Object.keys(envelope).sort(),['ciphertext','format','iv','tag']);
    assert.equal(envelope.ciphertext.length,4*Math.ceil(length/3));
    assert.deepEqual(readFileSync(file),bytes);
  }
});

test('a failed producer leaves the previous encrypted snapshot and cleans up staging',t=>{
  const {file}=fixture(t);
  replaceVaultSync(file,Buffer.from('previous'));
  const initial=fs.readFileSync(file),entries=fs.readdirSync(path.dirname(file));
  function* chunks(){
    yield Buffer.from('fixture'.repeat(500));
    const name=fs.readdirSync(path.dirname(file)).find(n=>n.endsWith('.tmp'));
    assert.ok(name);
    const partial=fs.readFileSync(path.join(path.dirname(file),name),'utf8');
    assert.ok(partial.length>1000);
    assert.ok(!partial.includes('fixture'));
    throw Error('stopped during iteration');
  }
  assert.throws(()=>replaceVaultChunksSync(file,chunks()),/stopped during iteration/);
  assert.deepEqual(fs.readFileSync(file),initial);
  assert.deepEqual(fs.readdirSync(path.dirname(file)),entries);
});

test('mid-stream disk full keeps previous checkpoint, retries all batches and restores tick order',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {db,file,open}=fixture(t);
  db.recordTick(tick);
  t.mock.timers.tick(30000);
  const prior=fs.readFileSync(file),entries=fs.readdirSync(path.dirname(file));
  const asset='指数🌏 "a"\\b';
  const bars=Array.from({length:1027},(_,i)=>({...bar,time:i,volume:i%2?100:null}));
  assert.equal(db.recordBars({source,asset,bars}),bars.length);
  for(let i=0;i<257;i++)assert.ok(db.recordTick({...tick,time:100+i}));
  const original=fs.writeFileSync;
  let calls=0;
  const fake=t.mock.method(fs,'writeFileSync',(...args)=>{
    if(++calls===5)throw Object.assign(Error('full'),{code:'ENOSPC'});
    return original(...args);
  });
  syncBuiltinESMExports();
  const logged=t.mock.method(console,'error',()=>{});
  try{
    t.mock.timers.tick(30000);
    assert.equal(calls,5);assert.equal(logged.mock.callCount(),1);
    assert.deepEqual(fs.readFileSync(file),prior);
    assert.deepEqual(fs.readdirSync(path.dirname(file)),entries);
  }finally{fake.mock.restore();syncBuiltinESMExports();logged.mock.restore();}
  t.mock.timers.tick(30000);
  const stable=fs.readFileSync(file);
  assert.notDeepEqual(stable,prior);
  db.close();
  assert.deepEqual(fs.readFileSync(file),stable);
  const check=open();
  try{
    assert.equal(check.summary().totalBars,1027);
    const last=check.queryBars({symbol:source.symbol,limit:1})[0];
    assert.equal(last.assetId,asset);assert.equal(last.volume,null);
    assert.deepEqual(check.queryTicks({limit:500}).map(q=>q.id),Array.from({length:258},(_,i)=>i+1));
  }finally{check.close();}
});
