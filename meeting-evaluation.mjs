import {midpoint} from './directions.mjs';
import {distance} from './web/model.js';

const minute=60000;
const coordinate=location=>{
  const [lng,lat]=location.split(',').map(Number);
  return {lng,lat};
};
const separation=(a,b)=>distance(coordinate(a),coordinate(b));

// Geometry is used solely to discover POIs. Every route still starts at the
// member's original entrance, including members left out of a search center.
export function meetingCenters(points,maximum=6){
  const sorted=points.toSorted((a,b)=>a.location.localeCompare(b.location));
  const centers=[midpoint(sorted)];
  const groups=sorted.map((_,n)=>sorted.filter((_,k)=>n!==k));
  if(sorted.length>3){
    for(const [n,p] of sorted.entries())for(const q of sorted.slice(n+1))groups.push([p,q]);
  }
  const pending=new Set(groups.map(midpoint));
  pending.delete(centers[0]);
  while(pending.size && centers.length<maximum){
    const gap=c=>Math.min(...centers.map(a=>separation(a,c)));
    const next=[...pending].sort((a,b)=>gap(b)-gap(a))[0];
    centers.push(next);pending.delete(next);
  }
  return centers;
}

export const placeKey=p=>p.id||JSON.stringify([p.location,p.name,p.address||'']);
export function mergePool(pool,rows,center){
  for(const place of rows){
    const key=placeKey(place);
    if(!pool.has(key))pool.set(key,{place,sources:new Set()});
    pool.get(key).sources.add(center);
  }
}

// Every source gets a chance before a dense area consumes all the slots.
// The agent determines suitability and order within each source.
export function coverAreas(entries,capacity,previous=[]){
  const picked=[...previous];
  const keys=new Set(picked.map(placeKey));
  const counts=new Map();
  const count=entry=>{
    for(const center of entry.sources)counts.set(center,(counts.get(center)||0)+1);
  };
  for(const entry of entries)if(keys.has(placeKey(entry.place)))count(entry);
  const remaining=entries.filter(e=>!keys.has(placeKey(e.place)));
  while(picked.length<capacity && remaining.length){
    const least=e=>Math.min(...[...e.sources].map(s=>counts.get(s)||0));
    const next=remaining.reduce((a,b)=>least(b)<least(a)?b:a);
    picked.push(next.place);count(next);
    remaining.splice(remaining.indexOf(next),1);
  }
  return picked;
}

export function routeIssue(person,report){
  const leg=report.legs[0];
  if(person.limit!=null && report.minutes>person.limit)return {message:person.name+'超过 '+person.limit+' 分钟上限'};
  for(const [field,value,label,unit] of [
    ['walkLimit',leg.mode==='walk'?report.meters:leg.mode==='bus'?leg.walkingMeters:0,'步行','米'],
    ['transferLimit',leg.mode==='bus'?leg.transferCount:0,'换乘','次'],
    ['fareLimit',leg.mode==='bus'?leg.fare:leg.mode==='walk'?0:undefined,'费用','元']
  ]){
    if(person[field]==null)continue;
    if(value==null)return {unknown:true,message:person.name+'的'+label+'信息待核实'};
    if(value>person[field])return {message:person.name+label+'超过 '+person[field]+' '+unit};
  }
  return null;
}

// A faster ride is not interchangeable with a walk. Compare like-for-like
// journeys only, and retain alternatives that genuinely improve a tradeoff.
export function improvesRoute(a,b){
  const [x]=a.legs,[y]=b.legs;
  if(a.minutes>=b.minutes||x.mode!==y.mode||x.departure!==y.departure||a.charging||b.charging)return false;
  if(x.mode==='bus' && (x.transitLabel!==y.transitLabel ||
    JSON.stringify(x.transfers)!==JSON.stringify(y.transfers)))return false;
  if(x.mode==='car' && JSON.stringify(x.traffic)!==JSON.stringify(y.traffic))return false;
  return ['meters','walkingMeters','transferCount','fare','tolls'].every(k=>
    x[k]==null&&y[k]==null || x[k]!=null&&y[k]!=null&&x[k]<=y[k]);
}

// Sweep possible arrival and duration windows instead of enumerating the
// Cartesian product of six members' route lists.
export function feasibleGroup(lists,{maxWait,maxSpread}){
  const all=lists.flat();
  const starts=(max,key)=>max==null?[0]:[...new Set(all.map(r=>r[key]))];
  let best,lowest=Infinity;
  for(const a of starts(maxWait,'arrival'))for(const t of starts(maxSpread,'minutes')){
    const picked=lists.map(routes=>routes.find(r=>
      (maxWait==null || r.arrival>=a && r.arrival<=a+maxWait*minute) &&
      (maxSpread==null || r.minutes>=t && r.minutes<=t+maxSpread)));
    if(!picked.every(Boolean))continue;
    const total=picked.reduce((s,r)=>s+r.minutes,0);
    if(total<lowest){lowest=total;best=picked;}
  }
  return best;
}

export const validMeeting=o=>!o.unknown&&!o.reason;
function noWorse(a,b){
  const x=a.legs[0],y=b.legs[0];
  if(!x||!y||x.mode!==y.mode||a.charging||b.charging||x.transitLabel!==y.transitLabel)return false;
  if(a.minutes>b.minutes || a.arrival>b.arrival || x.departure<y.departure)return false;
  if(x.mode==='car' && (x.traffic?.length||y.traffic?.length))return false;
  if((x.mode==='walk'||x.mode==='ride') && a.meters>b.meters)return false;
  return ['walkingMeters','transferCount','fare','tolls'].every(k=>
    x[k]==null&&y[k]==null || x[k]!=null&&y[k]!=null&&x[k]<=y[k]);
}
export function dominates(a,b,goal){
  if(!validMeeting(a)||!validMeeting(b)||a.total>=b.total)return false;
  if(goal==='wait'&&a.wait>b.wait || goal==='spread'&&a.spread>b.spread)return false;
  if(a.onward && (a.onward.arrival>b.onward.arrival || a.onward.leg.meters>b.onward.leg.meters))return false;
  if(b.returns?.some((r,n)=>!a.returns?.[n]||a.returns[n].minutes>r.minutes||a.returns[n].mode!==r.mode))return false;
  return a.reports.every((r,n)=>noWorse(r,b.reports[n]));
}

export function assessMeetings(options,weight){
  const valid=options.filter(validMeeting);
  if(!valid.length)return;
  const columns=valid[0].reports.map((_,n)=>valid.map(o=>o.reports[n].minutes));
  const baseline=columns.map(values=>Math.min(...values));
  const key=o=>o.place?placeKey(o.place):o;
  const locations=[...new Set(valid.map(key))];
  const range=columns.map((values,n)=>Math.max(...locations.map(k=>
    Math.min(...values.filter((v,index)=>key(valid[index])===k))))-baseline[n]);
  const leaders={};
  for(const o of valid){
    const extra=o.reports.map((r,n)=>r.minutes-baseline[n]);
    const maxExtra=Math.max(...extra);
    const score=o.total/baseline.length+weight*maxExtra;
    o.fairness={extra,maxExtra,score:Number(score.toFixed(2))};
  }
  for(const metric of ['score','maxExtra','total','longest','wait','spread']){
    const value=o=>o.fairness[metric]??o[metric];
    const min=Math.min(...valid.map(value));
    if(Number.isFinite(min))leaders[metric]=options.flatMap((o,n)=>validMeeting(o)&&value(o)===min?[n]:[]);
  }
  return {weight,baseline,range,comparable:locations.length>1,leaders};
}
