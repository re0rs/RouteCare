import {legColors} from './itinerary.js';
import {segmentColor,lineName} from './transit.js';

const trafficColors={'畅通':'#128457','缓行':'#C75D08','拥堵':'#D83A32','严重拥堵':'#911F3D','未知':'#718096'};
export const memberColors=['#194c77','#654c97','#176959','#96601e','#4c5082','#2c7580'];

export function canShowTraffic(option,settings) {
  if(settings.browse) return true;
  const driving=option.reports.flatMap(r=>r.legs).filter(l=>l.mode==='car');
  return !settings.expired && driving.length>0 && driving.every(l=>!l.forecast && !l.reference);
}
export function routeCoordinates(option) {
  const legs=option.reports.flatMap(r=>r.legs).concat(option.onward?.leg || []);
  return [option.place.location,...option.reports.map(r=>r.person.place.location),
    ...(option.stops||[]).map(s=>s.place.location),...legs.map(l=>l.to.location),...legs.flatMap(l=>l.paths.flat())];
}

// Both renderers use the same directed paths, selection and evidence.
export function routeLines(option,settings) {
  const lines=[];
  for(const {index,option:other} of settings.alternatives || []) {
    for(const report of other.reports) for(const leg of report.legs) for(const points of leg.paths) {
      if(points.length>1) lines.push({points,color:'#768bb2',width:6,dash:[],opacity:.8,z:3,detail:{type:'alternative',index}});
    }
  }
  if(settings.original && !settings.straight) {
    const original=settings.original;
    const legs=original.reports.flatMap(r=>r.legs).concat(original.onward?.leg || []);
    for(const leg of legs) for(const points of leg.paths) if(points.length>1) {
      lines.push({points,color:'#53637d',width:10,dash:[],opacity:.45,z:5});
    }
  }
  const ordered=option.reports.map((report,index)=>({report,index})).sort((a,b)=>Number(a.index===settings.focus)-Number(b.index===settings.focus));
  for(const {report,index} of ordered) {
    const color=ordered.length===1?'#155eef':memberColors[index];
    let opacity=settings.focus==null || index===settings.focus?1:.28;
    let z=settings.focus===index?40:10;
    function add(points,color,width,dash,detail,level) {
      if(points.length>1) lines.push({points,color,width,dash,detail,opacity,z:z+level,direction:!!(option.ordered && detail?.leg)});
    }
    if(settings.straight && !option.ordered) {
      add([report.person.place.location,option.place.location],color,3,[7,6],{type:'member',index},1);
      continue;
    }
    for(const leg of report.legs) {
      const stroke=option.ordered?legColors[leg.order-1]:color;
      if(option.ordered){
        const dim=settings.selectedLeg!=null && leg.order!==settings.selectedLeg;
        opacity=dim ? .22 : 1;
        z=dim?6:20;
        if(settings.straight){
          add([leg.from.location,leg.to.location],stroke,4,[7,6],{type:'road',index,leg},1);
          continue;
        }
      }
      const dash=leg.forecast?[9,5]:leg.mode==='walk'?[3,7]:[];
      for(const [pathIndex,path] of leg.paths.entries()) {
        const segment=leg.segments?.find(s=>s.pathIndex===pathIndex);
        if(segment){
          const walk=segment.kind==='walk';
          add(path,'#ffffff',walk?7:10,[],null,0);
          add(path,segmentColor(segment),walk?4:6,walk?[3,6]:[],{type:'road',index,leg,segment},1);
          continue;
        }
        add(path,ordered.length>1?color:'#ffffff',9,[],null,0);
        add(path,leg.mode==='car' && !option.ordered?trafficColors['未知']:stroke,6,dash,{type:'road',index,leg},1);
      }
      if(settings.expired || leg.reference) continue;
      for(const part of leg.traffic) {
        if(settings.selectedPart===part) add(part.path,'#233b4b',12,[],null,2);
        add(part.path,trafficColors[part.status] || trafficColors['未知'],6,dash,{type:'road',index,leg,part},3);
      }
    }
  }
  if(option.onward && !settings.straight) {
    const leg=option.onward.leg;
    for(const points of leg.paths) if(points.length>1) lines.push({points,color:'#4c5082',width:5,dash:[],opacity:1,z:11,detail:{type:'road',leg}});
  }
  return lines.sort((a,b)=>a.z-b.z);
}

function markerLayout(option,project){
  const anchors=option.stops?.map(s=>s.place) || [option.place];
  const occupied=anchors.map(p=>{
    const [x,y]=project(p.location);
    return [x,y-17,28];
  });
  // Shift only a badge, leaving the provider location and any drag origin intact.
  const candidates=[[0,0],[38,0],[-38,0],[0,-40],[0,40],[48,0],[-48,0],[38,34],[-38,34],[38,-34],[-38,-34],
    [64,0],[-64,0],[54,-40],[-54,-40],[54,40],[-54,40],[0,-76],[0,76],[84,0],[-84,0]];
  function reserve(place,halfWidth,centerOffset){
    const [x,y]=project(place.location);
    const shift=candidates.find(([dx,dy])=>occupied.every(([u,v,w])=>
      Math.abs(x+dx-u)>=halfWidth+w || Math.abs(y-centerOffset+dy-v)>=36)) || candidates[0];
    occupied.push([x+shift[0],y+shift[1]-centerOffset,halfWidth]);
    return shift;
  }
  const offsets=option.stops?[]:option.reports.map(r=>reserve(r.person.place,32,17));
  return {offsets,reserve};
}

function stationPins(option,settings,reserve){
  if(settings.straight)return [];
  const pins=[];
  option.reports.forEach((r,index)=>{
    if(settings.focus!=null && index!==settings.focus)return;
    for(const leg of r.legs){
      if(!leg.segments || settings.selectedLeg && settings.selectedLeg!==leg.order)continue;
      const rides=leg.segments.filter(s=>s.kind!=='walk');
      function station(place,text,segment,previous){
        if(!place?.location)return;
        // Overview keeps interchanges visible. Focus a person to see all stops.
        if(option.reports.length>1 && settings.focus==null && text!=='换')return;
        const label=({上:'上车',换:'换乘',下:'下车'})[text];
        const lines=[previous,segment].filter(Boolean).map(lineName).join(' → ');
        const title=label+' · '+place.name+' · '+lines;
        if(pins.some(p=>p.place.location===place.location && p.title===title))return;
        const shift=reserve(place,17,0);
        pins.push({type:'station',centered:true,place,text,title,shift,ring:segmentColor(segment),
          detail:{type:'road',index,leg,segment,place,label,lines}});
      }
      for(const [n,segment] of rides.entries()){
        const previous=rides[n-1],next=rides[n+1];
        station(segment.from,n?'换':'上',segment,previous);
        if(!next || next.from?.name!==segment.to?.name || !next.from?.location)station(segment.to,'下',segment);
      }
    }
  });
  return pins;
}

export function routePins(option,settings,project) {
  const pins=[],groups=[];
  for(const place of [...settings.pois || [],...settings.results || []]) {
    const [x,y]=project(place.location);
    const near=groups.find(g=>!place.marker && !g.group[0].marker && Math.hypot(g.x-x,g.y-y)<40);
    if(near)near.group.push(place);
    else groups.push({group:[place],x,y});
  }
  for(const {group} of groups){
    const place=group.find(p=>p.location===settings.selectedLocation) || group[0];
    const results=group.length>1 && group.every(p=>p.result && !p.choice);
    pins.push({place,group,text:place.marker?place.tag:'',
      type:place.marker || 'facility',cluster:group.length>1 && !results,
      detail:results?{type:'results',group}:{type:place.result?'result':'poi',place}});
  }
  if(settings.browse){
    const place=settings.device;
    if(place && !pins.length){
      pins.push({place,text:'',type:place.cached?'position cached':'position',
        centered:true,detail:{type:'device',place}});
    }
    return pins;
  }
  const {offsets,reserve}=markerLayout(option,project);
  pins.push(...stationPins(option,settings,reserve));
  if(option.ordered){
    const legs=option.reports[0].legs;
    const occupied=[];
    option.stops.forEach(({key,place,stay},n)=>{
      const last=n===option.stops.length-1;
      const text=n===0?'起':last?'终':String(n);
      const leg=legs[n-1];
      // Displace only the badge when stops coincide. Zooming in restores their original anchors.
      const [x,y]=project(place.location);
      const offsets=[[0,0],[0,46],[44,0],[-44,0],[0,-46],[44,46],[-44,46],[44,-46],[-44,-46]];
      const offset=offsets.find(([dx,dy])=>occupied.every(([u,v])=>Math.abs(x+dx-u)>=40 || Math.abs(y+dy-v)>=40)) || [0,0];
      occupied.push([x+offset[0],y+offset[1]]);
      pins.push({place,text,offset,type:n===0?'origin':last?'destination':'stopover',
        color:n===0?'#108557':last?'#cf3f36':legColors[n-1],editable:key,
        detail:{type:'stop',place,leg,stay,stopIndex:n,label:n===0?'起点':last?'终点':'途经点 '+n}});
    });
    return pins;
  }
  const group=option.reports.length>1;
  option.reports.forEach((r,index)=>{
    pins.push({place:r.person.place,text:group?r.person.name.slice(0,3):'起',type:'origin',color:memberColors[index],
      detail:{type:'member',index},offset:group && offsets[index]?.some(Boolean)?offsets[index]:undefined,editable:group?'person'+index:'origin'});
    for(const l of r.legs) if(l.to.location!==option.place.location) {
      const charge=(r.charging || option.charging)?.stops.some(c=>c.station.location===l.to.location);
      pins.push({place:l.to,text:charge?'充':'停',type:'stopover',detail:{type:'stop',place:l.to},editable:charge?null:'via'});
    }
  });
  pins.push({place:option.place,text:group?'会合':option.reports[0]?.person.place.location===option.place.location?'往返':'终',type:'destination',detail:{type:'end',place:option.place},editable:'destination'});
  if(option.onward) pins.push({place:option.onward.leg.to,text:'活动',type:'stopover',detail:{type:'end',place:option.onward.leg.to}});
  return pins;
}

export function decorateStation(button,spec){
  button.title=spec.title;
  button.setAttribute('aria-label',spec.title);
  button.style.setProperty('--station-color',spec.ring);
  const [dx,dy]=spec.shift;
  if(dx || dy){
    button.style.translate=dx+'px '+dy+'px';
    const line=document.createElement('i');
    line.className='stop-leader';
    line.style.background=spec.ring;
    line.style.width=Math.hypot(dx,dy)-13+'px';
    line.style.transform='rotate('+Math.atan2(-dy,-dx)+'rad) translateX(13px)';
    button.append(line);
  }
  const label=document.createElement('span');
  label.className='poi-label';
  const name=document.createElement('span');
  name.className='poi-name';
  name.textContent=spec.place.name;
  label.append(name);button.append(label);
}

export function decorateStop(button,{place,offset:[dx,dy],color,detail}){
  const member=detail.type==='member';
  button.classList.add(member?'route-member':'route-anchor');
  button.style.setProperty('--dx',dx+'px');
  button.style.setProperty('--dy',dy+'px');
  if(dx || dy){
    const line=document.createElement('i');
    line.className='stop-leader';
    line.style.background=color;
    line.style.width=Math.hypot(dx,dy-17)-16+'px';
    line.style.transform='rotate('+Math.atan2(17-dy,-dx)+'rad) translateX(16px)';
    button.append(line);
  }
  if(member)return;
  const label=document.createElement('span');
  label.className='poi-label';
  const name=document.createElement('span');
  name.className='poi-name';
  name.textContent=place.name;
  label.append(name);button.append(label);
}

export function mapButton(parent,text,title,action) {
  const b=document.createElement('button');
  b.type='button';b.textContent=text;b.title=title;b.setAttribute('aria-label',title);b.onclick=action;
  parent.append(b);
  return b;
}
