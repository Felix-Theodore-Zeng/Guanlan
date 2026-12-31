import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveDevice} from '../prototype/device-profile.js';
import {mobileChartLimit,mobileDrawingEnabled} from '../prototype/mobile-policy.js';

function check(input, native, expected, previous, choice='auto'){
  const result=resolveDevice(input,choice,previous,native);
  assert.equal(result.layout,expected);
  if(expected!=='desktop'){
    assert.equal(mobileChartLimit(result),expected==='tablet'?2:1);
    assert.equal(mobileDrawingEnabled('auto',result),expected==='tablet');
  }
  return result;
}
function view(w,h,extra={}){
  return {width:w,height:h,sw:w,sh:h,touch:5,coarse:true,ua:'Android',...extra};
}
test('native Duo follows UIKit before WebKit resizes, unknown falls back to phone geometry',()=>{
  const duo={platform:'ios',foldable:true,expanded:true,posture:'half-open'};
  const open=check(view(399,801),duo,'tablet');
  check(view(850,672),{...duo,expanded:false,posture:'closed'},'phone',open);
  check(view(850,672),{...duo,expanded:false,posture:'unknown'},'tablet');
  check(view(410,762),{platform:'ios',tablet:true},'tablet');
  check(view(844,390),{platform:'ios',phone:true},'phone');
  check(view(844,390),duo,'phone',open,'phone');
});
for(const hinges of [1,2])test('Android book, active hinges '+hinges+', stale browser signals, cover and split view',()=>{
  const native={platform:'android',hinges,hingeFamily:'book',posture:'flat',foldable:true,expanded:true,width:565,height:701};
  const open=check(view(375,820),native,'tablet');
  check(view(565,701),{...native,posture:'half-open'},'tablet');
  check(view(833,752,{columns:3}),{...native,width:371,height:810,posture:'unknown',hinges:0,expanded:false},'phone',open);
  check(view(390,755,{sw:800}),{...native,width:390,height:755,expanded:false},'phone',open);
  check(view(751,812),{...native,hinges:0,posture:'unknown'},'tablet',open);
  check(view(565,701),native,'desktop',open,'desktop');
});
test('clamshell stays a phone in both rotations, with no current sensor or with a large viewport',()=>{
  const native={platform:'android',hinges:1,hingeFamily:'flip',posture:'half-open',foldable:true,expanded:false};
  const flip=check(view(661,871),native,'phone');
  check(view(871,661,{angle:90,columns:2}),native,'phone',flip);
  check(view(661,871),{...native,hinges:0,posture:'unknown'},'phone',flip);
  check(view(661,871),{platform:'android',model:'SM-F766U'},'phone');
});
test('browser fallbacks retain the tested form factors through resize, keyboard and orientation changes',()=>{
  const phone='phone',pad='tablet';
  function sequence(model,steps){
   let prev=null;
   for(const [w,h,expect,options={}] of steps){
     let input={ua:'Mozilla/5.0 (Linux; Android 16; K) Mobile',model,sw:w,sh:h,width:w,height:h,lvh:h,touch:5,coarse:true,...options};
     for(const pref of ['phone','tablet','desktop','auto']){
      const d=resolveDevice(input,pref,prev);
      const target=pref==='auto'?expect:pref;
      assert.equal(d.layout,target, JSON.stringify({model,w,h,options,pref,prev,d}));
      if(d.family==='flip')assert.equal(d.foldable,false);
      if(target!=='desktop'){
       assert.equal(mobileChartLimit(d),target===pad?2:1);assert.equal(mobileDrawingEnabled('auto',d),target===pad);
      }
      if(pref==='auto')prev=d;;
     }
   }
  }
  for(const model of ['SM-F966B','Pixel 10 Pro Fold','HONOR Magic V5','Galaxy Z Fold7','Find N5','Xiaomi MIX Fold 4','vivo X Fold5','SM-F968N','HUAWEI Mate XT']){
   sequence(model,[[568,744,pad],[388,808,phone],[780,569,pad,{angle:90}],[568,744,pad,{columns:2}],[360,800,phone,{columns:2,bent:true}],[1068,819,pad,{columns:3}],[420,817,phone,{sw:1068}],[818,1068,pad,{rows:3,angle:90}],[1068,820,pad],[1068,337,pad,{editing:true,sh:820}],[382,813,phone]]);
  }
  for(const model of ['SM-F766U','SM-F761B','Galaxy Z Flip 6','MIX Flip','OPPO Find N3 Flip','motorola razr 50 ultra','Huawei Pocket 2','HUAWEI Pura X','Magic V Flip']){
   sequence(model,[[371,380,phone],[384,844,phone,{rows:2}],[844,384,phone,{columns:2,angle:90}],[640,920,phone],[670,820,phone,{columns:2}],[392,821,phone]]);
  }
  sequence('',[[500,785,pad,{columns:2}],[785,500,pad,{rows:2,angle:90}],[500,785,pad],[380,820,phone],[1040,780,pad,{columns:3}],[720,815,pad,{columns:2}],[380,820,phone],[536,755,pad]]);
  sequence('',[[380,820,phone],[820,380,phone,{angle:90}],[548,784,pad],[784,548,pad,{angle:90}],[382,825,phone],[810,360,phone]]);
  sequence('',[[528,940,phone,{rows:2}],[932,504,phone,{angle:270,columns:2}],[620,1024,phone],[360,370,phone]]);
  sequence('',[[568,780,phone],[568,780,phone,{bent:true}],[568,780,phone,{rows:2}],[410,805,phone,{bent:true}],[760,725,pad],[745,760,pad,{rows:2,angle:90}]]);
  sequence('',[[390,844,phone],[828,396,phone,{columns:2,angle:90}],[396,828,phone,{rows:2}],[392,413,phone]]);
  sequence('',[[1280,800,pad],[415,780,phone,{sw:1280,sh:800}],[1280,800,pad]]);
  sequence('',[[380,825,phone,{rows:2,bent:true}],[825,380,phone,{columns:2,angle:90,bent:true}],[615,829,phone],[829,615,phone,{angle:90}],[615,829,phone,{columns:2}],[381,399,phone]]);
});
