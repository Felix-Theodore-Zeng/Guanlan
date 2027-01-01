// Encrypted, paged capture history for the web account worker. SQLite sees
// only opaque page numbers. The key, series index and time ranges stay private.
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {createHash,randomUUID} from 'node:crypto';
import {accountContext} from '../account-context.mjs';
import {encryptFile,decryptFile,readFileSync,replaceVaultSync,replaceVaultChunksSync} from '../vault-files.mjs';
import {openPublic,publicFile} from './public-bars.mjs';

const size=256;
const digest=buf=>createHash('sha256').update(buf).digest('base64url');
const identity=({provider,symbol,timeframe,basis})=>({provider,symbol,timeframe,basis});
const key=row=>JSON.stringify(identity(row));
const cmp=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
const fail=()=>{throw Error('账户历史行情不完整或版本不符，原数据已保留');};
const validPrice=x=>x===null || Number.isFinite(x);
const ordered=(a,b)=>a.min-b.min;

export function openDiskHistory(directory) {
  const context=accountContext();
  if (!context || path.resolve(directory)!==path.resolve(context.directory,'captured')) fail();
  const file=path.join(directory,'history.v5.sqlite');
  const legacy=path.join(directory,'captured.vault.json');
  const marker=path.join(directory,'history.v5.ready');
  const ready=existsSync(marker);
  if (ready && !existsSync(file)) fail();
  const db=new DatabaseSync(file);
  let pool, head, selectPage, putPage, putIndex, timer, closed=false;
  const series=new Map(), ticks=[], pending=[];
  const stats={reads:0,writes:0,indexWrites:0};
  const seal=(name,bytes)=>encryptFile(context,path.join(directory,'v5',name),bytes);
  const unseal=(name,body)=>decryptFile(context,path.join(directory,'v5',name),body);
  function readHead() {
    const row=db.prepare('SELECT value FROM catalog WHERE id=0').get();
    if (!row) return null;
    const h=JSON.parse(unseal('head',row.value));
    if(h.version!==5 || !h.uuid || !Array.isArray(h.pages)) fail();
    return h;
  }
  function bucket(s) {
    const k=key(s);
    if(!series.has(k))series.set(k,{...identity(s),pages:[]});
    return series.get(k).pages;
  }
  function restore() {
    head=readHead();
    if(!head) fail();
    series.clear(); ticks.length=0;
    let i=0;
    for(const {id,value} of db.prepare('SELECT id,value FROM catalog WHERE id>0 ORDER BY id').iterate()){
      if (id!==++i || !head.pages[id-1]) fail();
      const p=JSON.parse(unseal('index-'+id+'-'+head.pages[id-1],value));
      if(p.id!==id || p.n<1 || p.n>size || p.min>p.max) fail();
      (p.s ? bucket(p.s) : ticks).push(p);
    }
    if(i!==head.pages.length || (db.prepare('SELECT MAX(id) n FROM payload').get().n??0)!==i)fail();
    for(const pages of [ticks,...Array.from(series.values(),s=>s.pages)]) {
      pages.sort(ordered);
      for(let j=1;j<pages.length;j++) if (pages[j].min<=pages[j-1].max) fail();
    }
  }
  function transact(fn,init=false) {
    if(closed) fail();
    db.exec('BEGIN IMMEDIATE');
    try {
      const old=readHead();
      if(init ? old!==null : old?.revision!==head.revision) fail();
      head.revision=randomUUID();
      fn();
      putIndex.run(0,seal('head',Buffer.from(JSON.stringify(head))));
      db.exec('COMMIT');
    } catch(error) {
      try{db.exec('ROLLBACK');}catch{}
      if(!init)restore();
      throw error;
    }
  }
  function read(p) {
    const row=selectPage.get(p.id);
    if(!row) fail();
    const raw=inflateRawSync(unseal('body-'+p.id+'-'+p.hash,row.value));
    if(digest(raw)!==p.hash)fail();
    const rows=JSON.parse(raw);
    if(rows.length!==p.n)fail();
    stats.reads++;
    if (p.s && p.at!=null) for(const r of rows) r[2]=p.at;
    return rows;
  }
  // Bar tuples are [openTime, privateAsset, fetchedAt, privateOHLCV | immutableRef].
  // A refresh with only a new uniform fetchedAt changes the encrypted index only.
  function save(rows,s,old) {
    const id=old?.id ?? head.pages.length+1;
    const p={id,min:rows[0][0],max:rows.at(-1)[0],n:rows.length};
    let data=rows;
    if(s) {
      p.s=identity(s);
      p.latest=Math.max(...rows.map(r=>r[2]));
      if(rows.every(r=>r[2]===p.latest)) {
        p.at=p.latest;
        data=rows.map(([time,asset,,price])=>[time,asset,null,price]);
      }
      p.shared=rows.filter(r=>typeof r[3]==='string').length;
    } else p.symbols=[...new Set(rows.map(r=>r[2]))];
    const raw=Buffer.from(JSON.stringify(data));
    p.hash=digest(raw);
    if(p.hash!==old?.hash) {
      putPage.run(id,seal('body-'+id+'-'+p.hash,deflateRawSync(raw,{level:1})));
      stats.writes++;
    } else if(p.at===old.at) return old;
    head.pages[id-1]=head.revision;
    putIndex.run(id,seal('index-'+id+'-'+head.revision,Buffer.from(JSON.stringify(p))));
    stats.indexWrites++;
    return p;
  }
  function split(rows,s,old) {
    const result=[];
    for(let i=0;i<rows.length;i+=size)
      result.push(save(rows.slice(i,i+size),s,i===0?old:null));
    return result;
  }
  function addBars(s,rows,eligible) {
    const pages=bucket(s);
    const groups=new Map();
    for(const row of rows) {
      let lo=0,hi=pages.length;
      while(lo<hi){
        const mid=(lo+hi)>>>1;
        if(pages[mid].min<=row.bar_time)lo=mid+1;else hi=mid;
      }
      const page=pages[Math.max(0,lo-1)];
      if(!groups.has(page))groups.set(page,new Map());
      const values=[row.open,row.high,row.low,row.close,row.volume];
      groups.get(page).set(row.bar_time,[row.bar_time,row.asset_id,row.fetched_at,
        pool.encode(s,row.bar_time,values,eligible)]);
    }
    for(const [page,changes] of groups) {
      if(page)for(const r of read(page))if(!changes.has(r[0]))changes.set(r[0],r);
      const next=split([...changes.values()].sort((a,b)=>a[0]-b[0]),s,page);
      if(page)pages.splice(pages.indexOf(page),1,...next);else pages.push(...next);
    }
  }
  function append(rows) {
    const tail=ticks.at(-1);
    const last=tail?.n<size ? tail : null;
    const values=last?read(last):[];
    for(const r of rows)values.push([r.id,r.provider,r.symbol,r.price,r.volume,r.quote_time,r.received_at]);
    const next=split(values,null,last);
    if(last)ticks.pop();
    ticks.push(...next);
  }
  function flush() {
    if(!pending.length)return;
    transact(()=>append(pending));
    pending.length=0;
  }
  function addTick(row) {
    if(closed) fail();
    if(pending.length>=64)flush();
    const id=(pending.at(-1)?.id ?? ticks.at(-1)?.max ?? 0)+1;
    pending.push({...row,id});
    if(!timer) {
      timer=setInterval(()=>{
        try{flush();clearInterval(timer);timer=null;}
        catch{console.error('账户逐笔行情写入失败，将重试');}
      },1000);
      timer.unref();
    }
  }
  function expand(s,[bar_time,asset_id,fetched_at,value]) {
    const [open,high,low,close,volume]=Array.isArray(value)?value:pool.resolve(s,bar_time,value);
    return {...identity(s),bar_time,asset_id,open,high,low,close,volume,fetched_at};
  }
  const tick=([id,provider,symbol,price,volume,quote_time,received_at])=>({id,provider,symbol,price,volume,quote_time,received_at});
  function queryBars(sym,timeframe,provider,basis,limit) {
    const matches=[...series.values()].filter(s=>s.symbol===sym && s.timeframe===timeframe &&
      (!provider || s.provider===String(provider).toLowerCase()) && (!basis || s.basis===basis));
    if(matches.length>1)throw Error('采集数据包含多个数据源或复权版本，请指定 provider 和 basis，禁止混合返回');
    const s=matches[0], rows=[];
    if(!s)return rows;
    for(let i=s.pages.length-1;i>=0 && rows.length<limit;i--) {
      const data=read(s.pages[i]);
      for(let j=data.length-1;j>=0 && rows.length<limit;j--){
        const r=expand(s,data[j]);
        rows.push({...r,time:r.bar_time});
      }
    }
    return rows.reverse();
  }
  function queryTicks(sym,limit) {
    const rows=[];
    for(let i=pending.length-1;i>=0 && rows.length<limit;i--)
      if(!sym || pending[i].symbol===sym)rows.push(pending[i]);
    for(let i=ticks.length-1;i>=0 && rows.length<limit;i--){
      const p=ticks[i];
      if(sym && !p.symbols.includes(sym))continue;
      const data=read(p);
      for(let j=data.length-1;j>=0 && rows.length<limit;j--)
        if(!sym || data[j][2]===sym)rows.push(tick(data[j]));
    }
    return rows;
  }
  function summary() {
    const list=[...series.values()].map(({pages,...s})=>({...s,
      barCount:pages.reduce((n,p)=>n+p.n,0),minTime:pages[0].min,maxTime:pages.at(-1).max,
      lastFetchedAt:pages.reduce((n,p)=>Math.max(n,p.latest),-Infinity)
    })).sort((a,b)=>cmp(a.symbol,b.symbol)||cmp(a.timeframe,b.timeframe)||cmp(a.provider,b.provider)||cmp(a.basis,b.basis));
    return {series:list,totalTicks:ticks.reduce((n,p)=>n+p.n,pending.length)};
  }
  function migrate() {
    head={version:5,uuid:randomUUID(),pages:[]};
    const old=existsSync(legacy)?JSON.parse(readFileSync(legacy,'utf8')):{captured_bars:[],captured_ticks:[]};
    const {captured_bars:bars,captured_ticks:quotes}=old;
    if(!Array.isArray(bars)||!Array.isArray(quotes))fail();
    const groups=new Map();
    for(const r of bars) {
      r.basis??='unspecified';
      if(![r.provider,r.symbol,r.timeframe,r.basis,r.asset_id].every(v=>typeof v==='string') ||
        ![r.bar_time,r.open,r.high,r.low,r.close,r.fetched_at].every(Number.isFinite) || !validPrice(r.volume))fail();
      const k=key(r);
      if(!groups.has(k))groups.set(k,[]);
      groups.get(k).push(r);
    }
    quotes.sort((a,b)=>a.id-b.id);
    for(let i=0;i<quotes.length;i++){
      const r=quotes[i];
      if(!Number.isSafeInteger(r.id) || r.id<1 || (i && r.id===quotes[i-1].id) ||
         typeof r.provider!=='string' || typeof r.symbol!=='string' || !Number.isFinite(r.price) ||
         !validPrice(r.volume) || !validPrice(r.quote_time) || !Number.isFinite(r.received_at))fail();
    }
    // Legacy records do not prove public provenance. Verify each encrypted
    // batch before committing the catalog. Leave the v1 file untouched.
    transact(()=>{
      for(const rows of groups.values()) {
        rows.sort((a,b)=>a.bar_time-b.bar_time);
        const s=rows[0], pages=bucket(s);
        for(let i=0;i<rows.length;i+=size) {
          const batch=rows.slice(i,i+size);
          for(let j=i;j<i+batch.length;j++)if(j && rows[j-1].bar_time===rows[j].bar_time)fail();
          const values=batch.map(r=>[r.bar_time,r.asset_id,r.fetched_at,[r.open,r.high,r.low,r.close,r.volume]]);
          const page=save(values,s);
          if(JSON.stringify(read(page))!==JSON.stringify(values))fail();
          pages.push(page);
        }
      }
      for(let i=0;i<quotes.length;i+=size){
        const batch=quotes.slice(i,i+size);
        append(batch);
        const verified=read(ticks.at(-1)).map(tick);
        for(const [j,row] of verified.entries())
          for(const field in row)if(row[field]!==batch[j][field])fail();
      }
    },true);
  }

  function* chunks() {
    yield Buffer.from('{"captured_bars":[');
    let first=true;
    for(const s of series.values())for(const p of s.pages){
      const rows=read(p).map(r=>expand(s,r));
      yield Buffer.from((first?'':',')+JSON.stringify(rows).slice(1,-1));
      first=false;
    }
    yield Buffer.from('],"captured_ticks":[');
    first=true;
    for(const p of ticks){
      yield Buffer.from((first?'':',')+JSON.stringify(read(p).map(tick)).slice(1,-1));
      first=false;
    }
    yield Buffer.from(']}');
  }
  function exportLegacy() {
    flush();
    if(closed || head.revision!==readHead()?.revision)fail();
    replaceVaultChunksSync(legacy,chunks());
  }

  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-1024; PRAGMA temp_store=MEMORY; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;');
    db.exec('CREATE TABLE IF NOT EXISTS catalog(id INTEGER PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS payload(id INTEGER PRIMARY KEY,value TEXT NOT NULL)');
    selectPage=db.prepare('SELECT value FROM payload WHERE id=?');
    putPage=db.prepare('INSERT OR REPLACE INTO payload VALUES(?,?)');
    putIndex=db.prepare('INSERT OR REPLACE INTO catalog VALUES(?,?)');
    pool=openPublic(publicFile(path.resolve(context.directory,'../..')));
    if(!readHead()) {
      if(ready || db.prepare('SELECT 1 FROM catalog LIMIT 1').get() || db.prepare('SELECT 1 FROM payload LIMIT 1').get())fail();
      migrate();
    }
    restore();
    if(ready) {
      if(readFileSync(marker,'utf8')!==head.uuid)fail();
    } else replaceVaultSync(marker,Buffer.from(head.uuid));
  } catch(error) {
    pool?.close();db.close();throw error;
  }
  return {
    upsert(rows,eligible){if(rows.length)transact(()=>addBars(rows[0],rows,eligible));},
    addTick,queryBars,queryTicks,summary,flush,exportLegacy,
    metrics:()=>({...stats,pages:head.pages.length,shared:[...series.values()].reduce((n,s)=>n+s.pages.reduce((m,p)=>m+p.shared,0),0)}),
    close(){
      if(closed)return;
      flush();
      // Explicit operator-only rollback mode. Never expose this via HTTP.
      if(process.env.GUANLAN_EXPORT_HISTORY_V1==='1')exportLegacy();
      closed=true;clearInterval(timer);pool.close();db.close();
    }
  };
}
