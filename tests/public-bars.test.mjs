import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {openPublic,publicFile,refreshPublic} from '../market-data/public-bars.mjs';

const t0=1704067200;
const spec={symbol:'BTCUSDT',provider:'binance',timeframe:'1h',basis:'not_applicable-none'};
const prices=[10,12,9,11,123];
const response=(url,p=prices)=>{
  const duration=new URL(url).searchParams.get('interval')==='1h'?3600:86400;
  return [[1000*t0,...p,1000*(t0+duration)-1],[1000*(t0+86400),...p,1000*(t0+86400+duration)-1]];
};
function fixture(t) {
  const dir=mkdtempSync(path.join(os.tmpdir(),'feed-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return publicFile(dir);
}
test('public scope is fixed and closed, duplicates and price revisions are immutable',async t=>{
  const file=fixture(t), now=1000*(t0+86400);
  const request=url=>response(url);
  assert.deepEqual(await refreshPublic(file,{request,now}),{added:4,total:4});
  assert.equal((await refreshPublic(file,{request,now})).added,0);
  const pool=openPublic(file);
  const hash=pool.encode(spec,t0,prices,true);
  assert.equal(typeof hash,'string');
  assert.equal((await refreshPublic(file,{request:url=>response(url,[10,12,9,12,0]),now})).total,8);
  assert.deepEqual(pool.resolve(spec,t0,hash),prices);
  assert.throws(()=>pool.resolve(spec,t0+1,hash));
  for(const change of [{provider:'private'},{symbol:'MY-WATCHLIST'},{basis:'split'},{timeframe:'1m'}])
    assert.equal(pool.encode({...spec,...change},t0,prices,true),prices);
  assert.equal(pool.encode(spec,t0,prices,false),prices);
  assert.equal(pool.encode(spec,t0+86400,prices,true),prices);
  assert.equal(readFileSync(file).includes('MY-WATCHLIST'),false);
  const db=new DatabaseSync(file);
  db.prepare('UPDATE spot_v1 SET o=99 WHERE hash=?').run(hash);
  db.close();
  assert.throws(()=>pool.resolve(spec,t0,hash));
  pool.close();
});
test('malformed batch is not committed and a missing pool never fetches', async t=>{
  const file=fixture(t);
  await assert.rejects(refreshPublic(file,{request:url=>response(url,[10,1,9,11,1])}));
  const pool=openPublic(file);
  assert.deepEqual(pool.encode(spec,t0,prices,true),prices);
  assert.throws(()=>pool.resolve(spec,t0,'missing'));
  pool.close();
});
