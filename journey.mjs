import {requestRoute} from './directions.mjs';
import {modes,times,chinaDate} from './intent.mjs';

const minute=60000;
const gaps={
  lighting:'沿线照明情况无法核实',pedestrian:'人行道连续性与人车分隔情况无法核实',
  accessible:'全程无障碍通行及电梯运行状态待核实',incidents:'未接入实时事故、施工和管制事件',
  crashRate:'缺少历史事故和车流量数据，无法比较事故率',ice:'区域天气无法确认道路是否结冰',
  security:'缺少沿线治安数据，无法比较人身安全'
};

export function journeyObjective(options,prefs){
  const metric={
    fastest:o=>o.total,
    shortWalks:o=>o.journey.walkTimeKnown?o.journey.maxWalkSeconds:null,
    lessWalking:o=>o.journey.walkDistanceKnown?o.journey.walkingMeters:null,
    transfers:o=>o.journey.transfersKnown?o.journey.transferCount:null
  }[prefs?.goal];
  if(!metric)return;
  const values=options.map(o=>o.journey&&!o.reason&&!o.unknown?metric(o):null);
  const minimum=Math.min(...values.filter(Number.isFinite));
  if(!Number.isFinite(minimum))return;
  return {goal:prefs.goal,minimum,indices:values.flatMap((v,n)=>v===minimum?[n]:[])};
}

// The time of an interchange walk belongs to both the provider's transit
// duration and our walking ledger. Never add it to the itinerary twice.
export function journeyMetrics(legs,prefs={}){
  let walkingMeters=0,walkSeconds=0,maxWalkSeconds=0,tailSeconds=0,maxWalkLeg=0;
  let walkTimeKnown=true,walkDistanceKnown=true,typesKnown=true,transfersKnown=true;
  let transferCount=0,previousTransit=false;
  const features=[],notices=[];
  function walk(segment,index){
    if(segment.meters==null)walkDistanceKnown=false;
    else walkingMeters+=segment.meters;
    const seconds=segment.seconds??(segment.minutes!=null?segment.minutes*60:undefined);
    if(seconds>0){
      walkSeconds+=seconds;
      tailSeconds+=seconds;
      if(tailSeconds>maxWalkSeconds){maxWalkSeconds=tailSeconds;maxWalkLeg=index+1;}
    }else if(segment.meters!==0)walkTimeKnown=false;
    if(!segment.walkSteps?.length && segment.meters!==0)typesKnown=false;
    let previous;
    for(const step of segment.walkSteps||[]){
      if(step.type==null)typesKnown=false;
      if(step.type && previous!==step.type)features.push({leg:index+1,type:step.type,location:step.location,road:step.road});
      previous=step.type;
    }
  }
  for(const [index,l] of legs.entries()){
    if(l.mode==='walk')walk(l,index);
    else if(l.mode==='bus'){
      const before=walkingMeters,parts=l.segments||[];
      if(!parts.length){if(l.walkingMeters!==0)walkTimeKnown=typesKnown=false;tailSeconds=0;}
      for(const s of parts){
        if(s.kind==='walk')walk(s,index);
        else tailSeconds=0;
      }
      if(l.walkingMeters!=null){
        // Provider totals and rounded steps can differ by one metre.
        const measured=walkingMeters-before;
        if(l.walkingMeters>measured+1)walkTimeKnown=typesKnown=false;
        // Keep the measured lower bound when a conflicting total omits walks.
        if(l.walkingMeters<measured-1)walkDistanceKnown=false;
        else walkingMeters=before+l.walkingMeters;
      }else if(!parts.some(s=>s.kind==='walk'))walkDistanceKnown=false;
      if(l.transferCount==null)transfersKnown=false;
      else transferCount+=l.transferCount;
      if(previousTransit)transferCount++;
      previousTransit=true;
    }else {tailSeconds=0;previousTransit=false;}
    if(l.stay>0&&l.rest)tailSeconds=0;
    if(l.stay>0)previousTransit=false;
  }
  for(const key of prefs.safety||[])notices.push(gaps[key]);
  if(prefs.cold)notices.push('步行包含站内接驳，室外停留和候车时间待确认');
  if(legs.some(l=>l.mode==='car')&&legs.some(l=>l.mode!=='car'))notices.push('换乘处的停车位与停车耗时待核实');
  if(prefs.majorRoads&&legs.some(l=>l.mode==='car'&&l.forecast))notices.push('未来驾车预测未核实大路优先策略');
  if(prefs.avoidWalkTypes?.length&&!typesKnown)notices.push('部分步行路段的道路类型待核实');
  return {walkingMeters,walkSeconds,maxWalkSeconds,maxWalkLeg,tailSeconds,transferCount,
    walkTimeKnown,walkDistanceKnown,transfersKnown,typesKnown,features,notices};
}

function checkMetrics(m,p){
  for(const [limit,value,known,label,unit] of [
    [p.maxWalkMinutes,m.maxWalkSeconds/60,m.walkTimeKnown,'连续步行','分钟'],
    [p.maxWalkMeters,m.walkingMeters,m.walkDistanceKnown,'累计步行','米'],
    [p.maxTransfers,m.transferCount,m.transfersKnown,'换乘','次']
  ]){
    if(limit==null)continue;
    if(value>limit)return {reason:label+'超过 '+limit+' '+unit};
    if(!known)return {unknown:true,reason:label+'数据不完整，无法核实上限'};
  }
  if(p.requireAvoid&&p.avoidWalkTypes?.length){
    if(m.features.some(f=>p.avoidWalkTypes.includes(f.type)))return {reason:'仍经过要求避开的步行设施'};
    if(!m.typesKnown)return {unknown:true,reason:'步行设施数据不完整，无法核实避让'};
  }
  if(p.requireSafety&&p.safety?.length)return {unknown:true,reason:p.safety.map(k=>gaps[k]).join('，')};
}

function strategies(mode,p,avoid){
  const result=[undefined];
  if(mode==='bus'){
    if(p.cold||p.maxWalkMeters!=null||p.maxWalkMinutes!=null||['shortWalks','lessWalking'].includes(p.goal))result.push('3');
    if(p.goal==='transfers'||p.maxTransfers!=null)result.push('2');
    if(['metro','metroFirst'].includes(p.transit))result.push('7');
    if(p.goal==='fastest')result.push('8');
  }
  if(mode==='car'&&p.majorRoads)result.push(avoid?'44':'37');
  return result;
}
function allowedTransit(l,p){
  if(l.mode!=='bus'||!['public','metro'].includes(p.transit))return true;
  const rides=l.segments?.filter(s=>s.kind!=='walk');
  return rides?.length&&rides.every(s=>p.transit==='metro'?s.kind==='metro':['bus','metro','rail','ferry'].includes(s.kind));
}
function identity(l){
  return JSON.stringify([l.mode,l.seconds??l.minutes*60,l.meters,l.transfers,l.walkingMeters,l.fare,l.tolls,
    l.segments?.map(s=>[s.kind,s.name,s.meters,s.seconds]),l.paths,l.walkSteps?.map(s=>s.type)]);
}

// Keep representatives of different tradeoffs when the entire frontier won't
// fit. Capping search is an approximation and must be visible in the result.
function representatives(rows,limit,p){
  if(rows.length<=limit)return rows;
  const selected=new Set(),by=f=>rows.toSorted((a,b)=>f(a)-f(b));
  const orders=[by(r=>r.minutes),by(r=>r.metrics.walkTimeKnown?r.metrics.maxWalkSeconds:Infinity),
    by(r=>r.metrics.walkDistanceKnown?r.metrics.walkingMeters:Infinity),
    by(r=>r.metrics.transfersKnown?r.metrics.transferCount:Infinity),
    by(r=>r.metrics.tailSeconds)];
  if(p.avoidWalkTypes?.length)orders.push(by(r=>r.metrics.features.filter(f=>p.avoidWalkTypes.includes(f.type)).length));
  for(const mode of modes){
    const first=orders[0].find(r=>r.legs.at(-1).mode===mode);
    if(first)selected.add(first);
  }
  for(let n=0;n<rows.length;n++)for(const order of orders){
    if(selected.size>=limit)return [...selected];
    selected.add(order[n]);
  }
  return [...selected];
}
function conditions(stops,i,lookup,departure){
  if(!i.journey?.weather&&!i.journey?.cold)return;
  const today=chinaDate(i.referenceTime),date=chinaDate(departure);
  const areas=new Map();
  for(const {place} of stops){
    let code=place.adcode;
    if(!code&&areas.size===0)code=lookup('reverse',{location:place.location,extensions:'base'},'天气','确认天气所在区域',true).value;
    if(!code||areas.has(code)||areas.size>=3)continue;
    const current=today===date && Math.abs(i.referenceTime-departure)<minute;
    const w=lookup('weather',{city:code,extensions:current?'base':'all'},'天气','查询出发时段的区域天气',true).value;
    const day=w?.days?.find(d=>d.date===date);
    areas.set(code,day?{city:w.city,reporttime:w.reporttime,...day}:current&&w?.weather?w:null);
  }
  return [...areas.values()].filter(Boolean);
}

export function buildJourneys(i,stops,lookup,departure,budget){
  const prefs=i.journey||{},weather=conditions(stops,i,lookup,departure);
  const {deadline}=times(i);
  const count=stops.length-1,queries=new Set();
  let truncated=false,allowance=0;
  // Count distinct provider requests, not branches or worker replays. Reserve
  // enough lookups to reach the last stop before exploring extra departures.
  const limited=(tool,params,...args)=>{
    const key=tool+JSON.stringify(params);
    if(!queries.has(key)&&queries.size>=allowance){truncated=true;return {value:null};}
    queries.add(key);return lookup(tool,params,...args);
  };
  const available=Math.max(1,budget-stops.length-6-(weather?5:0));
  const reorder=prefs.optimizeOrder&&count>2&&!i.legModes?.some(m=>m!=='auto');
  let rows=[{legs:[],visited:[stops[0]],minutes:0,carAt:stops[0].place.location}],failure;
  for(let n=0;n<count;n++){
    const cache=new Map(),next=[];
    allowance=Math.ceil(available*(n+1)/count);
    failure=null;
    const destinations=row=>reorder&&n<count-1?stops.slice(1,-1).filter(s=>!row.visited.includes(s)):[stops[n+1]];
    for(const row of rows)for(const to of destinations(row)){
      const fromStop=row.visited.at(-1),from=fromStop.place;
      const at=departure+row.minutes*minute;
      const locked=i.legModes?.[n]??(row.legs[0]?.mode||i.mode);
      const choices=locked==='auto'?(prefs.allowedModes||modes):[locked];
      let why='';
      for(const mode of choices){
        if(prefs.allowedModes&&!prefs.allowedModes.includes(mode)){why='所选方式不符合允许的交通方式';continue;}
        if(mode==='car'&&(locked==='auto'||prefs.privateCar||prefs.returnCar)&&row.carAt!==from.location){
          why='车辆未停在此处，无法接续驾车';continue;
        }
        const key=[fromStop.key,to.key,mode,at].join('|');
        if(!cache.has(key)){
          const found=new Map();
          for(const strategy of strategies(mode,prefs,i.avoid)){
            const route=requestRoute(limited,from,to.place,mode,{...i,ordered:true,direct:false,routeStrategy:strategy},at,'逐段算路');
            if(!route)continue;
            const {alternatives=[],...main}=route;
            for(const leg of [main,...alternatives]){
              if(!allowedTransit(leg,prefs)){why='未查到符合乘车限制的公共交通路线';continue;}
              const id=identity(leg);
              if(!found.has(id))found.set(id,{...leg,order:n+1,toKey:to.key,stay:to.stay,rest:to.rest,strategies:[]});
              const sources=found.get(id).strategies;
              const source=strategy??(mode==='car'&&i.avoid?'33':'default');
              if(!sources.includes(source))sources.push(source);
            }
            if(main.forecast)break;
          }
          cache.set(key,[...found.values()]);
        }
        for(const leg of cache.get(key)){
          const legs=[...row.legs,leg],metrics=journeyMetrics(legs,prefs);
          const minutes=row.minutes+leg.minutes+to.stay;
          const branch={legs,visited:[...row.visited,to],minutes,metrics,carAt:mode==='car'?to.place.location:row.carAt};
          const issue=checkMetrics(metrics,prefs)||
            (deadline && departure+minutes*minute>deadline?{reason:'无法在指定时刻前到达'}:null)||
            (i.limit&&minutes>i.limit?{reason:'超过行程时长上限'}:null)||
            (n===count-1&&prefs.returnCar&&branch.carAt!==to.place.location?{reason:'行程结束时无法取回车辆'}:null);
          if(issue){
            if(!failure||failure.missing||(!failure.unknown&&issue.unknown))failure={...branch,...issue};
          }else next.push(branch);
        }
      }
      failure??={...row,visited:[...row.visited,to],unknown:true,missing:{index:n,from,to:to.place,mode:locked},
        reason:'第 '+(n+1)+' 程 '+from.name+' → '+to.place.name+' · '+(why||'暂无可用路线')};
    }
    if(!next.length){rows=[failure];break;}
    const limit=n===count-1?10:16;
    if(next.length>limit)truncated=true;
    rows=representatives(next,limit,prefs);
  }
  if(prefs.extraMinutes!=null&&!rows[0].reason){
    const fastest=Math.min(...rows.map(r=>r.minutes));
    rows=rows.filter(r=>r.minutes<=fastest+prefs.extraMinutes);
  }
  return {rows,weather,truncated};
}
