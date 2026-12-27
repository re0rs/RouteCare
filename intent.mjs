import {coord} from './directions.mjs';
import {maxWaypoints,waypointKey,isWaypoint,travelModes} from './web/itinerary.js';

export const modes=['car','walk','ride','bus'];
const integer=(v,min,max)=>Number.isInteger(Number(v)) && Number(v)>=min && Number(v)<=max;
const label=v=>typeof v==='string' ? v.trim().slice(0,60) : '';
const numeric=['range','reserve','target','chargeMinutes','stay','limit'];
const timeValue=t=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
export const emptyIntent=()=>({people:[],interests:[]});
export function discoverySpec(d) {
  if(d==null) return null;
  const keywords=Array.isArray(d.keywords)?[...new Set(d.keywords.map(label).filter(Boolean))]:[];
  if(!['via','destination'].includes(d.target) || !['origin','destination','center','route'].includes(d.anchor)
    || !keywords.length || keywords.length>4 || !integer(d.radius,100,50000)) throw Error('请检查候选搜索条件');
  return {target:d.target,anchor:d.anchor,radius:Number(d.radius),keywords};
}

export function chinaDate(ms=Date.now()) {
  return new Date(ms+8*3600000).toISOString().slice(0,10);
}
export function times(i) {
  const reference=i.referenceTime ?? Date.now();
  const date=i.date || chinaDate(reference);
  const epoch=t=>Date.parse(date+'T'+t+':00+08:00');
  return {departure:i.time ? epoch(i.time) : reference,deadline:i.deadline ? epoch(i.deadline) : null,
    activityDeadline:i.activityDeadline ? epoch(i.activityDeadline) : null};
}
export function applyFields(previous,fields) {
  const next=structuredClone(previous);
  if (!fields || typeof fields!=='object') return next;
  for (const k of ['origin','destination','via','city','priority','activity']) {
    if (typeof fields[k]!=='string') continue;
    const name=label(fields[k]);
    if (next[k]!==name) {
      delete next.locations?.[k];
      if (name && next.discovery?.target===k) delete next.discovery;
    }
    next[k]=name;
  }
  for (const k of ['time','deadline','activityDeadline']) {
    if (!(k in fields)) continue;
    if (fields[k] && !timeValue(fields[k])) throw Error('时间格式应为 14:00');
    next[k]=fields[k] || '';
  }
  if ('date' in fields) {
    if (fields.date && (!/^\d{4}-\d\d-\d\d$/.test(fields.date) || !Number.isFinite(Date.parse(fields.date)))) throw Error('请检查出发日期');
    next.date=fields.date || '';
  }
  if (fields.mode) {
    if(!travelModes.includes(fields.mode)) throw Error('交通方式无效');
    next.mode=fields.mode;
    if(fields.mode!=='car') next.ev=false;
  }
  if('waypoints' in fields){
    if(!Array.isArray(fields.waypoints) || fields.waypoints.length>maxWaypoints)throw Error('最多添加 '+maxWaypoints+' 个途经点');
    next.waypoints=fields.waypoints.map(p=>{
      const name=label(p?.name),stay=p?.stay??0;
      if(!name || !integer(stay,0,1440))throw Error('请检查途经点名称和停留分钟');
      return {name,stay:Number(stay)};
    });
    for(const k of Object.keys(next.locations||{})){
      if(isWaypoint(k) && next.waypoints[Number(k.slice(3))]?.name!==next.locations[k].name)delete next.locations[k];
    }
    if(next.waypoints.length){delete next.via;delete next.locations?.via;}
    if(next.legModes?.length!==next.waypoints.length+1)delete next.legModes;
  }
  if('legModes' in fields){
    if(!Array.isArray(fields.legModes) || fields.legModes.length && (fields.legModes.length!==(next.waypoints?.length||0)+1 ||
      fields.legModes.some(mode=>!travelModes.includes(mode))))throw Error('每段行程都需要有效的出行方式');
    if(fields.legModes.length)next.legModes=[...fields.legModes];
    else delete next.legModes;
  }
  if('discovery' in fields) next.discovery=discoverySpec(fields.discovery);
  if('compareMinutes' in fields) {
    if(!integer(fields.compareMinutes,-10080,10080)) throw Error('比较时段无效');
    next.compareMinutes=Number(fields.compareMinutes);
  }
  if(fields.compare===false) next.compareMinutes=0;
  if(fields.compare===true && !next.compareMinutes) next.compareMinutes=30;
  for (const k of numeric) {
    if (!(k in fields)) continue;
    if (fields[k]==='' || fields[k]==null) delete next[k];
    else if (integer(fields[k],k==='reserve'?0:1,5000)) next[k]=Number(fields[k]);
    else throw Error('请检查里程和停留时间');
  }
  for (const k of ['ev','avoid','meeting','along','roundTrip','booked']) if(typeof fields[k]==='boolean') next[k]=fields[k];
  if (Array.isArray(fields.interests)) next.interests=[...new Set(fields.interests.map(label).filter(Boolean))].slice(0,6);
  if (Array.isArray(fields.people)) {
    if (fields.people.length>6) throw Error('每次最多规划 6 人');
    next.people=fields.people.map((p,i)=>{
      const origin=label(p.origin);
      if (previous.people?.[i]?.origin!==origin) delete next.locations?.['person'+i];
      const person={name:label(p.name)||'成员'+(i+1),origin,mode:modes.includes(p.mode)?p.mode:'',time:timeValue(p.time)?p.time:''};
      if(person.mode==='bus' && ['bus','metro','public'].includes(p.transitOnly))person.transitOnly=p.transitOnly;
      if(p.ev===true && person.mode==='car') {
        person.ev=true;
        for(const k of ['range','reserve','target','chargeMinutes']) {
          if(p[k]==null || p[k]==='') continue;
          if(!integer(p[k],k==='reserve'?0:1,5000)) throw Error('请检查'+person.name+'的补能条件');
          person[k]=Number(p[k]);
        }
      }
      return person;
    });
  }
  if(Array.isArray(fields.points)) {
    if(fields.points.length>maxWaypoints+2) throw Error('请确认起终点和途经点');
    for(const point of fields.points) Object.assign(next,applyFields(next,{point}));
  }
  if (fields.point) {
    const {key,location,name}=fields.point;
    const waypoint=isWaypoint(key) && next.waypoints?.find((_,n)=>waypointKey(n)===key);
    if ((!waypoint && !/^(origin|destination|via|activity|person[0-5])$/.test(key)) || !coord(location)) throw Error('地图位置无效');
    next.locations ??= {};
    const place={name:label(name)||'地图选点',location,city:label(fields.point.city)||next.city||'',adcode:label(fields.point.adcode),
      id:label(fields.point.id),type:label(fields.point.type),address:label(fields.point.address),entrance:fields.point.entrance===true};
    next.locations[key]=place;
    if(next.discovery?.target===key) delete next.discovery;
    if(key.startsWith('person') && !next.people[Number(key.slice(6))]) throw Error('成员不存在');
    if(waypoint)waypoint.name=place.name;
    else if (key.startsWith('person')) next.people[Number(key.slice(6))].origin=place.name;
    else next[key]=place.name;
  }
  if(next.ev && !next.meeting) next.mode='car';
  if(next.roundTrip && !next.meeting) {
    next.destination=next.origin;
    if(next.locations?.origin) next.locations.destination=next.locations.origin;
    else delete next.locations?.destination;
  }
  return next;
}
