const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const estimate=s=>Array.from(s).reduce((sum,c)=>sum+(/[\u0000-\u00ff]/.test(c)?6.5:11.5),0);
const gap=5;
function short(text,width){
  let s='';
  for(const c of text){
    if(estimate(s+c)>width-3)return s.slice(0,-1)+'…';
    s+=c;
  }
  return s;
}
function publisher(source){
  let name=String(source?.publisher||'').trim();
  try{if(!name)name=new URL(source.url).hostname;}catch{}
  return name.replace(/^(www\.|news\.)/i,'').slice(0,1).toUpperCase()||'i';
}
export function peer(event){
  return {id:event.id,time:(event.barTime??event.time)*1000,price:event.price,title:String(event.title).replace(/\s+/g,' ').trim().slice(0,84),
    side:event.sentiment,badges:[...new Set((event.sources||[]).map(publisher))].slice(0,3)};
}
function overlap(a,b){
  return a.x<b.x+b.w+gap&&a.x+a.w+gap>b.x&&a.y<b.y+b.h+gap&&a.y+a.h+gap>b.y;
}
// Project every sibling in the same chart coordinates. Persist no pixel positions.
// Both edges and adjacent bars are candidates so that panning works on narrow panes.
export function placeEvents(points,width,height){
  const placed=[];
  const visible=points.filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=width&&p.y>=0&&p.y<=height);
  const top=Math.min(height*.44,width<480?94:78),bottom=Math.min(44,height*.20);
  for(const p of visible){
    const h=24, lead=12+Math.max(1,p.badges.length)*12;
    const w=Math.min(clamp(estimate(p.title)+lead+14,84,width<460?147:202),width-12);
    if(w<58||height<h+12)continue;
    const dir=p.side<0?1:-1;
    let best,lowest=Infinity;
    for(const side of [1,-1])for(const offset of [20,55,96])for(const level of [1,-1,2,-2,3,-3,4,-4,0,5,-5,6,-6]){
      const x=clamp(p.x+(side===1?offset:-offset-w),6,width-w-6);
      const y=clamp(p.y-h/2+dir*level*31,top,height-h-bottom);
      const rect={x,y,w,h};
      if(placed.some(a=>overlap(a,rect)))continue;
      const endX=clamp(p.x,x+10,x+w-10),endY=clamp(p.y,y+2,y+h-2);
      const d=Math.hypot(endX-p.x,endY-p.y);
      if(d<12)continue;
      const obscured=visible.filter(q=>q.x>x-6&&q.x<x+w+6&&q.y>y-6&&q.y<y+h+6).length;
      const score=Math.abs(d-55)+obscured*250+(level<0?10:0)+(Math.abs(endY-p.y)<8?26:0);
      if(score<lowest){
        lowest=score;
        best={...rect,id:p.id,lead,text:short(p.title,w-lead-6),end:[endX,endY]};
      }
    }
    if(best)placed.push(best);
  }
  return placed;
}
export function eventShapes(ctx){
  const a=ctx.points[0],event=ctx.props.event;
  if(!a||!event)return [];
  const active=ctx.view?.selected||ctx.view?.hovered;
  const data=peer(event);
  const peers=Array.isArray(ctx.props.peers)?ctx.props.peers:[data];
  const projected=peers.map(p=>({...p,x:p.id===event.id?a[0]:ctx.x(p.time),y:p.id===event.id?a[1]:ctx.y(p.price)}));
  const box=placeEvents(projected,ctx.width,ctx.height).find(p=>p.id===event.id);
  const color=event.sentiment>0?'#10b7d5':event.sentiment<0?'#ef912e':'#9e94d9';
  const stroke={color,width:active?1.8:1,dash:'solid'};
  const dot={kind:'marker',at:a,shape:'circle',size:active?10:7,fill:color,stroke:null,front:true};
  if(!box){
    if(!active)return [dot];
    const pos=[clamp(a[0],55,ctx.width-55),clamp(a[1]-20,18,ctx.height-16)];
    return [dot,{kind:'text',at:pos,text:short(data.title,105),size:11,color:'#fff',align:'center',baseline:'middle',plate:{fill:'#171f2c',radius:8,padding:5,stroke:color},front:true}];
  }
  const {x,y,w,h,text,lead,end}=box,mid=y+h/2;
  const out=[
    {kind:'line',from:a,to:end,stroke,opacity:active?1:.8},
    dot,
    {kind:'rect',from:[x,y],to:[x+w,y+h],radius:h/2,fill:active?'#263950':'#171f2c',stroke,front:true},
    {kind:'text',at:[x+lead,mid],text,size:11,align:'left',baseline:'middle',color:'#f0f5fb',maxWidth:w-lead-4,front:true}
  ];
  for(const [i,name]of data.badges.entries()){
    const center=[x+12+i*12,mid];
    out.push({kind:'ellipse',center,rx:7.7,fill:'#e7edf5',stroke:'#142332',front:true},
      {kind:'text',at:center,text:name,size:9,bold:true,align:'center',baseline:'middle',color:'#1b3044',front:true});
  }
  return out;
}
