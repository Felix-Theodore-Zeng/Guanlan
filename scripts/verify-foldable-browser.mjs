// Run after npm run build and npm --prefix mobile run stage.
// Real web authentication and workspace. In the mobile run only the Capacitor
// boundary is simulated. No real-device storage, enrollment or signing needed.
import {chromium,webkit} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const devices={
  duo:['iPhone',[466,678,1],[669,951,2],[951,585,2,90],[466,678,1],[669,951,2]],
  book:['SM-F966B',[375,820,1],[563,744,2],[744,563,2,90],[375,820,1],[714,812,2]],
  tri:['HUAWEI Mate XT',[381,805,1],[575,788,2],[1068,819,3],[819,1068,3,90],[383,812,1]],
  flip:['SM-F766U',[370,382,1],[389,852,2],[852,389,2,90],[370,382,1]],
  ipad:['iPad',[834,1194,1],[1194,834,1,90]],
  iphone:['iPhone',[390,844,1],[844,390,1,90]],
  tablet:['Android Tablet',[800,1200,1],[1200,800,1,90]]
};
function state(name,[width,height,panels,angle=0],native){
 const ios=['duo','ipad','iphone'].includes(name), flip=name==='flip', fold=panels>1;
 const tablet=name==='ipad'||name==='tablet',wide=tablet||(fold&&!flip);
 const profile={platform:ios?'ios':'android',width,height,model:devices[name][0],tablet,phone:!wide,
   foldable:['duo','book','tri','flip'].includes(name),expanded:fold&&!flip,
   posture:fold?(panels===2?'half-open':'flat'):(name==='duo'?'closed':'unknown'),
   hinges:ios?0:panels-1,hingeFamily:ios||!fold?'':flip?'flip':'book',safeArea:{}};
 const across=flip===(angle===90);
 // Duo Safari can lack all hinge signals.
 const rects=Array.from({length:ios?1:panels},(_,i)=>({left:across?i*width/panels:0,top:across?0:i*height/panels}));
 return {width,height,angle,rects,wide,native,profile};
}
function sensors(s){
 window.__fold=s;
 Object.defineProperties(screen,{width:{configurable:true,get:()=>window.__fold.width},height:{configurable:true,get:()=>window.__fold.height}});
 if(screen.orientation)Object.defineProperty(screen.orientation,'angle',{configurable:true,get:()=>window.__fold.angle});
 Object.defineProperty(window,'viewport',{configurable:true,get:()=>({segments:window.__fold.rects})});
}
const bridge=`
 const db=new Map();
 export const DeviceProfile={
 getProfile:async()=>window.__fold.profile,
 addListener:async(event,handler)=>{if(event==='profileChanged')window.__profile=handler;return {remove(){}};},
 store:async({database,store,key,operation,changes})=>{
  if(operation==='write'){
   for(const c of changes){
    const space=database+'/'+c.store,rows=db.get(space)||new Map();
    if(c.clear)rows.clear();else if(c.remove)rows.delete(c.key);else rows.set(c.key,c.value);
    db.set(space,rows);
   }
   return {};
  }
  const rows=Array.from(db.get(database+'/'+store)||[],([key,value])=>({key,value}));
  return {rows:rows.filter(x=>key===undefined||key===x.key)};
 },
 request:async()=>({status:503,data:'{}',headers:{}}),cancelRequest:async()=>{}
 };
 export const SystemBars={setStyle:async()=>{}},Filesystem={},Share={},CapacitorHttp={},
 LocalNotifications={checkPermissions:async()=>({display:'denied'}),getPending:async()=>({notifications:[]}),cancel:async()=>{},addListener:async()=>({remove(){}})};
`;
const results=[];
async function verify(browser,name,locale,native,url){
 const [model,...series]=devices[name],start=state(name,series[0],native);
 const ios=start.profile.platform==='ios';
 const userAgent=ios?'Mozilla/5.0 ('+model+'; CPU OS 27_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1':'Mozilla/5.0 (Linux; Android 15; '+model+') AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36';
 const context=await browser.newContext({viewport:{width:start.width,height:start.height},isMobile:true,hasTouch:true,userAgent,locale,serviceWorkers:'block'});
 const page=await context.newPage(),errors=[];page.setDefaultTimeout(12000);
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(sensors,start);
 if(native)await page.route('**/mobile-native.js',r=>r.fulfill({contentType:'text/javascript',body:bridge}));
 const inspect=()=>page.evaluate(()=>({mode:document.documentElement.dataset.layoutMode,draw:document.querySelector('#mobile-draw-toggle')?.getAttribute('aria-pressed'),count:document.querySelectorAll('#chart-grid .chart-card').length,charts:document.body.dataset.mobileCharts,capacity:document.body.dataset.mobileCapacity,tab:document.body.dataset.mobileTab,error:document.querySelector('#account-error')?.textContent?.slice(0,120)}));
 try{
  await page.goto(url);
  await page.waitForSelector('#account-username');
  assert.equal(await page.locator('.ip-login-title span').innerText(),'1.2.0');
  assert.equal(await page.evaluate(()=>!!window.GuanlanMobile),native);
  const manages=await page.evaluate(async()=> (await import('./account-actions.js')).canManageAccount());
  assert.equal(manages,!native);
  for(const opt of ['tablet','phone','desktop','auto']){
   await page.locator('#account-gate [data-layout-option="'+opt+'"]').evaluate(el=>el.click());
   assert.equal((await inspect()).mode,opt==='auto'?(start.wide?'tablet':'phone'):opt);
  }
  assert(await page.locator('#account-gate .account-card').evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1));
  const password='Temp!'+randomUUID();
  await page.locator('#account-mode').evaluate(s=>{s.value='register';s.dispatchEvent(new Event('change'));});
  await page.fill('#account-username','fold'+randomUUID().slice(0,10));
  await page.fill('#account-password',password);await page.fill('#account-confirmation',password);
  await page.locator('#account-gate button[type=submit]').click();
  await page.check('#recovery-confirm');await page.click('#continue-account');
  await page.waitForSelector('body.tv-mobile [data-mobile-tab="chart"]');
  await page.click('button[data-mobile-tab="chart"]');
  for(const step of series){
   const s=state(name,step,native);
   await page.setViewportSize({width:s.width,height:s.height});
   await page.evaluate(x=>{window.__fold=x;if(x.native)window.__profile(x.profile);window.dispatchEvent(new Event('resize'));},s);
   await page.waitForFunction(wide=>document.documentElement.dataset.layoutMode===(wide?'tablet':'phone')&&document.body.dataset.mobileCapacity===(wide?'2':'1')&&document.querySelector('#mobile-draw-toggle')?.getAttribute('aria-pressed')===String(wide),s.wide,{timeout:4000});
   await page.waitForFunction(n=>Array.from(document.querySelectorAll('#chart-grid .chart-card')).filter(c=>c.offsetWidth>0&&c.offsetHeight>0).length===n,s.wide?2:1,{timeout:3000});
   await page.waitForTimeout(460); // Cover the delayed posture sample too.
   const info=await inspect();assert.equal(info.mode,s.wide?'tablet':'phone');
   assert.equal(info.draw,String(s.wide));assert.equal(info.charts,s.wide?'2':'1');
   results.push({locale,name,native,width:s.width,height:s.height,...info});
  }
  if(name==='book'||name==='duo'){
   for(const count of [1,2]){
    await page.locator('#chart-grid [data-focus-chart="0"]').click();
    await page.waitForFunction(n=>document.querySelectorAll('#chart-grid .chart-card').length===n,count,{timeout:3500});
    assert.equal((await inspect()).draw,'true');
   }
  }
  assert.deepEqual(errors,[]); console.log('PASS',locale,native?'bridge':'web',name,series.length);
 }catch(e){console.error('FAIL',locale,native?'bridge':'web',name,await inspect().catch(()=>null),errors.slice(0,4));throw e;}
 finally{await context.close();}
}
const dir=await mkdtemp(path.join(tmpdir(),'guanlan-layout-'));
try{
 for(const native of [false,true]){
  if(process.env.FOLD_HOST&&process.env.FOLD_HOST!==(native?'app':'web'))continue;
  const home=path.join(dir,native?'mobile':'web');
  const child=spawn(process.execPath,['server.mjs','--port=0'],{env:{HOME:dir,PATH:process.env.PATH,GUANLAN_DATA_DIR:home,SYNC_DATA_DIR:path.join(home,'sync'),GUANLAN_STATIC_DIR:path.resolve(native?'mobile/www':'prototype')},stdio:['ignore','pipe','inherit']});
  try{
   const url=await new Promise((ok,fail)=>{child.stdout.on('data',b=>{const u=String(b).match(/http:\/\/127\.0\.0\.1:\d+/);if(u)ok(u[0]);});child.once('exit',code=>fail(Error('Server exited '+code)));});
   for(const engine of [chromium,webkit]){
    const targets=Object.keys(devices).filter(n=>['duo','ipad','iphone'].includes(n)===(engine===webkit)&&(!process.env.FOLD_TARGET||process.env.FOLD_TARGET===n));
    if(!targets.length)continue;
    const browser=await engine.launch(engine===chromium?{executablePath:process.env.GUANLAN_TEST_CHROMIUM}:{});
    try{for(const locale of ['zh-CN','en-US'])for(const name of targets)await verify(browser,name,locale,native,url);}
    finally{await browser.close();}
   }
  }finally{if(child.exitCode===null){const done=new Promise(ok=>child.once('exit',ok));child.kill();await done;}}
 }
}finally{await rm(dir,{recursive:true,force:true});}
console.log('PASS total posture checks:',results.length);
