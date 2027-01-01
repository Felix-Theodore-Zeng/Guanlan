// This producer has no user/request input. Every installation with a provisioned
// database refreshes exactly this universe, even when there are no sessions.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import path from 'node:path';

export const publicFile = root => path.join(root,'public-bars-v4.sqlite');
const symbols = ['BTCUSDT','ETHUSDT'];
const seconds = {'1h':3600,'1d':86400};
const basis = 'not_applicable-none';
const key = values => createHash('sha256').update(JSON.stringify(['binance-spot-v1',basis,...values])).digest('base64url');
const columns = 'symbol,frame,t,o,h,l,c,v';

function parseClosed(symbol, frame, rows, now) {
  if (!Array.isArray(rows) || !rows.length) throw Error('公共行情源未返回数据');
  const period = seconds[frame];
  const values = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 7 || row.slice(0,7).some(x=>x==null || String(x).trim()===''))
      throw Error('公共行情格式异常');
    const [ms,o,h,l,c,v,end] = row.slice(0,7).map(Number);
    if (![ms,o,h,l,c,v,end].every(Number.isFinite) || ms<=0 || ms%(period*1000) ||
        end!==ms+period*1000-1 || l<=0 || l>Math.min(o,c) || h<Math.max(o,c) || v<0)
      throw Error('公共行情校验失败');
    if (end<now) values.push([symbol,frame,ms/1000,o,h,l,c,v]);
  }
  return values;
}

async function download(url) {
  const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
  if (!res.ok) throw Error('公共源暂不可用');
  return res.json();
}

export async function refreshPublic(file, {request=download, now=Date.now(), initial=false}={}) {
  const rows=[];
  for (const symbol of symbols) for (const frame of Object.keys(seconds)) {
    const url='https://data-api.binance.vision/api/v3/klines?'+new URLSearchParams({
      symbol,interval:frame,limit:initial?'1000':'26'
    });
    rows.push(...parseClosed(symbol,frame,await request(url),now));
  }
  if (!rows.length) throw Error('未取得已收盘的公共行情');
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    db.exec('CREATE TABLE IF NOT EXISTS spot_v1 (hash TEXT PRIMARY KEY,symbol TEXT,frame TEXT,t INTEGER,o REAL,h REAL,l REAL,c REAL,v REAL) WITHOUT ROWID');
    const put=db.prepare('INSERT INTO spot_v1(hash,'+columns+') VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(hash) DO NOTHING');
    let added=0;
    for (const values of rows) added+=put.run(key(values),...values).changes;
    db.exec('COMMIT');
    return {added,total:db.prepare('SELECT count(*) n FROM spot_v1').get().n};
  } finally { db.close(); }
}

// A missing pool never triggers symbol-dependent fetches. New values then stay
// encrypted. A missing or damaged existing reference must never return a new price.
export function openPublic(file) {
  let db, get;
  if (file && existsSync(file)) {
    try {
      db=new DatabaseSync(file,{readOnly:true});
      db.exec('PRAGMA busy_timeout=3000; PRAGMA cache_size=-384; PRAGMA trusted_schema=OFF');
      get=db.prepare('SELECT '+columns+' FROM spot_v1 WHERE hash=?');
    } catch { db?.close(); db=null; }
  }
  function resolve(series,time,hash) {
    const row=get?.get(hash);
    if (!row || row.symbol!==series.symbol || row.frame!==series.timeframe || time!==row.t ||
        series.provider!=='binance' || series.basis!==basis || key(Object.values(row))!==hash)
      throw Error('公共行情版本缺失或损坏，请恢复公共库');
    return [row.o,row.h,row.l,row.c,row.v];
  }
  return {
    encode(series,time,values,eligible) {
      if (!eligible || !get || series.provider!=='binance' || series.basis!==basis ||
          !symbols.includes(series.symbol) || !Object.hasOwn(seconds,series.timeframe)) return values;
      const hash=key([series.symbol,series.timeframe,time,...values]);
      const row=get.get(hash);
      return row && key(Object.values(row))===hash ? hash : values;
    },
    resolve, close(){db?.close();}
  };
}

// Provisioning the pool is opt-in. Refresh at :05 UTC, independent of usage.
export function startPublicRefresh(root) {
  const file=publicFile(root);
  if (!existsSync(file)) return;
  function schedule() {
    const hour=3600000;
    const delay=hour-((Date.now()-300000)%hour);
    setTimeout(async()=>{
      try { await refreshPublic(file); }
      catch { console.error('公共行情定时更新失败，保留原有版本'); }
      finally { schedule(); }
    },delay).unref();
  }
  schedule();
}
