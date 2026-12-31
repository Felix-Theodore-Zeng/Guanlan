// Evaluate *current* usable space separately from the kind of hinge. Never
// persist raw device identifiers, angle or screen history across page loads.
function androidFold(input,previous,large,native) {
  const {sw,sh,width:w,height:h,lvh=0,model='',ua='',angle=0,columns=1,rows=1}=input;
  const sid=Math.min(sw,sh)||Math.min(w,h);
  const longest=Math.max(sw,sh)||Math.max(w,h);
  const aspect=longest/sid;
  const text=model+' '+ua;
  // Explicit family matches beat inferred geometry. Android UA reduction can
  // leave only a generic "K"; in that case use the layout and transitions.
  const flip=/\b(?:SM-F7\d\d[A-Z0-9]*|(?:Z|Mix|Find N\d?|Pocket|Magic V)?[ -]?Flip\d*|Razr\w*|(?:Huawei )?Pocket [2S]|Pura X)\b/i.test(text);
  const book=/\b(?:SM-F9\d\d[A-Z0-9]*|(?:Tri|Z |Pixel (?:\d+ Pro )?|X |Mix )?Fold\d*|Mate X(?:[ST]|\d+)\w*|Magic V\d+|Find N\d+)\b/i.test(text);
  const before=previous?.platform==='android'?previous:null;
  const rotated=Math.abs(angle)%180===90;
  const panels=Math.max(columns,rows);
  const stacked=(rotated?columns:rows)>1 && (rotated?rows:columns)===1;
  const across=(rotated?rows:columns)>1 && (rotated?columns:rows)===1;
  const oldShort=before?Math.min(before.sw,before.sh):0;
  const oldLong=before?Math.max(before.sw,before.sh):0;
  // Rotation swaps the axes, and split-screen changes only the window.
  // Neither is evidence of an inner screen becoming active.
  const opened=oldShort>0&&sid>=oldShort*1.32&&oldLong/oldShort>=1.60&&
    longest>=oldLong*0.78&&longest<=oldLong*1.55&&aspect<=1.65;
  const threePanels=panels>=3;
  const looksFlip=panels===2&&stacked&&aspect>=1.72&&
    (rotated?sw>sh:sh>sw);
  const compactBook=sid>=480&&aspect<=1.68;
  let family=before?.family||'';
  const axis=native?.hingeFamily;
  if(flip)family='flip';
  else if(native?.hinges>=2)family='book';
  else if(axis==='flip'||axis==='book')family=axis;
  else if(book||threePanels)family='book';
  // A resize, zoom change or delayed two-panel report cannot by itself
  // undo clear clamshell evidence for this tab, even after rotation.
  else if(!family&&looksFlip)family='flip';
  else if(!family&&(opened||(across&&compactBook)))family='book';
  // Only a genuinely wide viewport can override the 600px default. A fold
  // event arriving late on the cover or an ordinary clamshell never can.
  if(family==='flip')large=false;
  else if(family==='book'){
    const wide=w>=Math.min(560,Math.max(470,sid*0.84));
    const tall=Math.max(h,lvh)>=Math.min(485,sid*0.75);
    const keyboard=input.editing&&before?.layout==='tablet'&&
      before.sw===sw&&before.sh===sh&&Math.abs(w-before.width)<6;
    const cover=aspect>1.77||sid<480;
    large=!cover&&wide&&(keyboard||large||(compactBook&&tall));
  }else if((input.bent||input.segmented)&&aspect>1.77){
    large=false;
  }
  // A live book divider outranks delayed screen/segment reports. The
  // Android bridge never infers a closed hinge from an empty feature list.
  if(family==='book'&&native?.hinges>0&&['flat','half-open'].includes(native.posture))
    large=native.expanded;
  else if(native?.foldable&&native.posture==='closed')large=false;
  else if(native?.foldable&&native.posture==null&&family!=='flip')large=native.expanded;
  return {large,family};
}

// Native bounds (dp/points) remain stable during WebView keyboard resizes.
// The browser's screen dimensions and segments are independent evidence when
// a vendor sends no hinge data. Manual choices only override presentation.
export function resolveDevice(input, preference='auto', previous=null, native=null) {
  const ios=native?.platform==='ios',droid=native?.platform==='android';
  if(ios||droid){
    const width=native.width||input.width, height=native.height||input.height;
    input={...input,width,height,lvh:height,model:native.model||input.model,
      ua:ios?(native.tablet?'iPad':'iPhone'):'Android '+(input.ua||'')};
  }
  const {ua='', os='', touch=0, coarse=false, width:w,height:h,sw,sh,
    segmented=false, bent=false, formFactors=[], editing=false, lvh=0}=input;
  const applePhone=!droid&&/iPhone|iPod/i.test(ua);
  const appleTablet=!droid&&(/iPad/i.test(ua)||(!applePhone&&!/Android|Windows|Linux|CrOS/i.test(ua)&&
    (/Macintosh/i.test(ua)||/iPad/i.test(os))&&touch>1));
  const apple=applePhone||appleTablet;
  // Treat an explicit Android UA as stronger than a sanitized desktop platform hint.
  const desktopOS=!droid&&(/Windows|CrOS/i.test(ua)||(!/Android|Linux/i.test(ua)&&/Windows|CrOS/i.test(os)));
  // Android Chrome can send a Linux desktop UA when "Desktop site" is on.
  const android=!apple&&!desktopOS&&(/Android/i.test(ua+' '+os)||
    (/Linux/i.test(ua+' '+os)&&touch>1&&(coarse||/arm|aarch64/i.test(os)))||
    formFactors.includes('Tablet')||formFactors.includes('Mobile'));
  const platform=apple?'ios':android?'android':'web';
  const mobile=apple||android||(!desktopOS&&touch>0&&coarse&&!/Macintosh|X11/i.test(ua));
  const short=Math.min(w,h), screenShort=Math.min(sw,sh)||0;
  const paired=segmented||bent;
  let layout='desktop',family='';
  if(mobile||(paired&&!desktopOS&&touch>0)){
    // Use screen geometry for browser chrome and soft keyboards. For Android
    // split windows the activity width, not the entire display, is decisive.
    const sameScreen=previous&&previous.sw===sw&&previous.sh===sh;
    const sameWidth=sameScreen&&Math.abs(previous.width-w)<6;
    const inset=screenShort>=600&&w>=600&&h>=490&&Math.abs(Math.max(sw,sh)-w)<48;
    // Estimate Android's window short side without subtracting a transient URL bar.
    // 'folded' can lag a screen switch and can also describe a narrow flip phone.
    const stableHeight=Math.max(h,lvh);
    let large=Math.min(w,stableHeight)>=600||inset;
    if(applePhone){
      // A Duo inner Safari window can be only 585px high in landscape.
      // Its narrow split windows retain the larger inner screen when exposed.
      large=screenShort>=560||Math.min(w,stableHeight)>=550||
        (paired&&short>=500&&Math.max(w,h)>=665);
    }else if(appleTablet){
      large=true;
    }else if(!lvh&&sameWidth&&previous.platform===platform&&Math.abs(previous.height-h)<=112&&
             Math.min(h,previous.height)>=480&&previous.layout!=='desktop'){
      large=previous.layout==='tablet';
    }
    if(sameWidth&&editing&&previous.layout!=='desktop')large=previous.layout==='tablet';
    // A viewport spanning two physical regions is additional evidence on
    // large devices. A hinge alone never turns a small cover into a tablet.
    if(segmented&&screenShort>=600&&w>=560&&stableHeight>=540)large=true;
    if(android)({large,family}=androidFold(input,previous,large,native));
    if(ios&&native.tablet)large=true;
    else if(ios&&native.foldable&&native.posture!=='unknown')large=native.expanded;
    layout=large?'tablet':'phone';
  }
  // The manual choice describes the intended UI even on another physical host.
  // In auto mode remember a hinge, but never assume 'continuous' means closed.
  const foldable=preference==='auto'&&layout!=='desktop'&&family!=='flip'&&
    (native?.foldable||family==='book'||paired||!!previous?.foldable||
     (applePhone&&layout==='tablet')||(/\b(?:Duo|Fold\d*)\b/i.test(ua)&&mobile));
  if(preference!=='auto')layout=preference;
  return {layout,platform,width:w,height:h,sw,sh,foldable,family,
    expanded:foldable&&layout==='tablet',tablet:!foldable&&layout==='tablet',phone:layout==='phone'};
}
