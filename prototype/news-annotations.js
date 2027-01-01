import {peer} from './event-layout.js';
export function anchorEvent(event,context){
 const rows=context.anchorBars||context.observations?.[0]?.bars||[];
 if(!rows.length)return {...event,price:undefined};
 let i=rows.findLastIndex(b=>b.time<=event.time);
 if(i<0)i=0;
 const seconds=/^(\d+)(m|h|d|w)$/.exec(context.selection?.timeframe||'');
 const interval=seconds?Number(seconds[1])*({m:60,h:3600,d:86400,w:604800})[seconds[2]]:Infinity;
 const day=t=>Math.floor(t/86400);
 if(event.precision==='date'){
   const first=rows.findIndex(b=>day(b.time)===day(event.time));
   if(first>=0)i=first;else if(rows[i+1])i++;
 }else if(rows[i+1]&&event.time>=rows[i].time+interval)i++;
 const b=rows[i],price=(event.sentiment>0?b.high:event.sentiment<0?b.low:b.close)??b.close;
 return {...event,price,barTime:b.time};
}
export function validNewsURL(value){try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:null;}catch{return null;}}
export function rangeAnnotationUpdates(document,result,createDrawing){
 const selected=document.drawings.find(d=>d.id===result.drawingId&&d.type==='airange');
 if(!selected)throw Error('原选区已删除；分析保留在研究面板，未向其他图表添加标记');
 const times=selected.anchors.map(a=>a.time/1000).sort((a,b)=>a-b);
 if(times.length!==2||Math.abs(times[0]-result.selection.from)>.001||Math.abs(times[1]-result.selection.to)>.001)throw Error('选区已被修改；分析仍对应原选区，未自动添加标记');
 const existing=new Set(document.drawings.map(d=>d.id)),updates=[];
 const accepted=(result.events||[]).filter(e=>e?.id&&Number.isFinite(e.time)&&Number.isFinite(e.price)&&
  e.time>=result.selection.from&&e.time<=result.selection.to&&e.sources?.length&&e.sources.every(s=>validNewsURL(s.url)));
 const peers=accepted.map(peer);
 for(const [lane,event]of accepted.entries()){
  if(existing.has(event.id))continue;

  updates.push(createDrawing('ainews',{id:event.id,paneId:selected.paneId||'price',anchors:[{time:(event.barTime??event.time)*1000,price:event.price}],locked:true,visible:true,style:{lineColor:event.sentiment>0?'#10b7d5':event.sentiment<0?'#ef912e':'#9e94d9',lineWidth:1,lineStyle:'solid'},props:{event:structuredClone(event),lane,peers}}).serialize());existing.add(event.id);
 }
 const {body,question,events,news,agent,generatedAt,provider,model,selection,drawingId,scope}=result;
 updates.push({...selected,props:{...selected.props,aiResearch:{body,question,events,news,agent,generatedAt,provider,model,selection,drawingId,scope}}});
 return updates;
}
