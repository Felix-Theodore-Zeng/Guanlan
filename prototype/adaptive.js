import {mobileChromeInsets} from './mobile-policy.js';
import {uiLanguage} from './i18n.js';
import {resolveDevice} from './device-profile.js';

const key='guanlan.layoutMode.v1';
const modes=['auto','desktop','tablet','phone'];
const names={desktop:'Desktop',tablet:'Pad',phone:'Phone'};
let current='auto', observed, profile, timer, formFactors=[], model='';
try {
  const pref=window.localStorage.getItem(key);
  if(modes.includes(pref))current=pref;
} catch {}
export const layoutMode=()=>profile.layout;
export const browserMobileDevice=()=>profile;

const coarse=matchMedia('(pointer: coarse)');
const segmentQueries=['horizontal','vertical'].flatMap(axis=>[2,3].map(count=>({
  axis,count,query:matchMedia('('+axis+'-viewport-segments: '+count+')')
})));
function readSegments(){
  const rects=Array.from(window.viewport?.segments||[]);
  let columns=1,rows=1;
  if(rects.length>1){
    const unique=key=>new Set(rects.map(r=>Math.round(r[key]))).size;
    columns=unique('left');rows=unique('top');
  }
  for(const {axis,count,query} of segmentQueries)if(query.matches){
    if(axis==='horizontal')columns=Math.max(columns,count);
    else rows=Math.max(rows,count);
  }
  return {columns,rows,segmented:columns>1||rows>1||rects.length>1};
}
const bent=matchMedia('(device-posture: folded)');
// Measure the stable large viewport without resizing or styling the workspace.
const heightProbe=CSS.supports('height','100lvh')?document.createElement('span'):null;
if(heightProbe){
  heightProbe.setAttribute('aria-hidden','true');
  heightProbe.style.cssText='position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none;contain:strict';
  document.body.append(heightProbe);
}
function readSignals(){
  const n=window.navigator;
  const box=document.activeElement;
  return {ua:n.userAgent,os:[n.platform,n.userAgentData?.platform].join(' '),
    touch:n.maxTouchPoints,coarse:coarse.matches,formFactors,
    // A wide desktop workspace can inflate window.innerWidth on a phone.
    // Use the actual root viewport, independent of content overflow and pinch zoom.
    width:document.documentElement.clientWidth||window.innerWidth,
    height:document.documentElement.clientHeight||window.innerHeight,
    sw:screen.width,sh:screen.height,lvh:heightProbe?.offsetHeight||0,
    ...readSegments(),angle:screen.orientation?.angle??window.orientation??0,model,
    bent:bent.matches||n.devicePosture?.type==='folded',
    editing:!!(box?.isContentEditable||box?.matches('input,textarea'))};
}
function update(){
  for(const el of document.querySelectorAll('[data-layout-option]')){
    if(el.tagName==='SELECT')el.value=current;
    else el.setAttribute('aria-pressed',String(el.dataset.layoutOption===current));
  }
  for(const el of document.querySelectorAll('[data-resolved-mode]')){
    if(el.textContent!==names[profile.layout])el.textContent=names[profile.layout];
  }
}
function refresh(){
  const input=readSignals();
  if((!input.width||!input.height)&&profile)return;
  const last=profile;
  const native=globalThis.GuanlanMobile?.profile;
  observed=resolveDevice(input,'auto',observed,native);
  profile=current==='auto'?observed:resolveDevice(input,current,null,native);
  const root=document.documentElement;
  root.dataset.layoutMode=profile.layout;
  if(profile.layout==='desktop'){
    delete root.dataset.mobileForm;
    root.style.removeProperty('--mobile-tab-bottom');
  }else{
    root.dataset.mobileForm=profile.foldable?(profile.expanded?'expanded':'folded'):profile.tablet?'tablet':'phone';
    if(native){
      const insets=mobileChromeInsets({...native,tablet:profile.layout==='tablet'});
      root.style.setProperty('--mobile-tab-bottom',insets.tabBottom+'px');
    }else if(profile.platform==='ios'){
      root.style.setProperty('--mobile-tab-bottom','min(env(safe-area-inset-bottom, 0px), '+(profile.tablet?12:16)+'px)');
    }else root.style.removeProperty('--mobile-tab-bottom');
  }
  update();
  if(last&&last.layout!==profile.layout)window.dispatchEvent(new Event('guanlan-layout-mode'));
}
// A second sample after the resize burst catches stale posture / segment data.
function schedule(){
  clearTimeout(timer);
  timer=setTimeout(()=>{refresh();timer=setTimeout(refresh,260)},130);
}
for(const q of [...segmentQueries.map(q=>q.query),bent,coarse,screen.orientation,navigator.devicePosture])q?.addEventListener?.('change',schedule);
for(const name of ['resize','orientationchange','pageshow','focusout'])window.addEventListener(name,schedule);
window.addEventListener('guanlan-device-profile',refresh);
window.visualViewport?.addEventListener('resize',schedule);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)schedule()});
refresh();
const hints=navigator.userAgentData;
if(hints?.getHighEntropyValues&&navigator.maxTouchPoints>0){
  const keys=observed.platform==='android'?['formFactors','model']:['formFactors'];
  hints.getHighEntropyValues(keys).then(v=>{
    if(Array.isArray(v.formFactors))formFactors=v.formFactors;
    if(typeof v.model==='string')model=v.model;
    schedule();
  }).catch(()=>{});
}
function setMode(value){
  if(!modes.includes(value)||value===current)return;
  current=value;
  try{window.localStorage.setItem(key,current);}catch{}
  clearTimeout(timer);
  refresh();
}
export function layoutPicker(location){
  const compact=location==='desktop';
  const en=uiLanguage()==='en';
  const title=en?'Layout':'界面布局';
  const labels=en?['Auto','Desktop','Pad','Phone']:['自动','桌面','平板','手机'];
  const box=document.createElement('div');
  box.className='ip-layout ip-'+location;
  box.setAttribute('translate','no');
  if(compact){
    const select=document.createElement('select');
    select.setAttribute('aria-label',title);select.title=title;
    modes.forEach((mode,i)=>select.add(new Option((en?'Layout · ':'布局 · ')+labels[i],mode)));
    select.value=current;
    select.dataset.layoutOption='select';
    select.addEventListener('change',()=>setMode(select.value));
    box.append(select);
  }else{
    const text=document.createElement('span');text.textContent=title;
    const resolved=document.createElement('small');resolved.dataset.resolvedMode='';
    resolved.textContent=names[profile.layout];resolved.setAttribute('aria-live','polite');
    const group=document.createElement('div');group.className='ip-choices';
    group.setAttribute('role','group');group.setAttribute('aria-label',title);
    modes.forEach((mode,i)=>{
      const button=document.createElement('button');button.type='button';
      button.textContent=labels[i];button.dataset.layoutOption=mode;
      button.setAttribute('aria-pressed',String(current===mode));
      button.addEventListener('click',()=>setMode(mode));
      group.append(button);
    });
    box.append(text,resolved,group);
  }
  return box;
}
