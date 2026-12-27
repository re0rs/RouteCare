import {transitLabel,vehicleKind} from './web/transit.js';

export function places(data) {
  if(!Array.isArray(data.pois)) throw Error('高德地点结果缺少 pois 字段。');
  return data.pois.filter(p=>p?.name && coord(p.location)).map(p=>{
    const entrance=coord(p.navi?.entr_location);
    return {name:p.name,id:p.id || '',location:entrance?p.navi.entr_location:p.location,entrance,
      ...(p.business?{tag:String(p.business.keytag || p.business.rectag || p.business.tag || '').slice(0,100),
        hours:String(p.business.opentime_today || '').slice(0,100)}:{}),
      ...(p.distance!=='' && Number.isFinite(Number(p.distance)) && p.distance!=null?{distance:Number(p.distance)}:{}),
      ...(p.citycode?{citycode:String(p.citycode)}:{}),
      type:String(p.type || ''),typecode:String(p.typecode || ''),city:String(p.cityname || ''),adcode:String(p.adcode || ''),address:String(p.address || '')};
  });
}

export const trafficLabels = ['未知','畅通','缓行','拥堵','严重拥堵'];
export const coord = value => typeof value==='string' &&
  /^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?$/.test(value) &&
  value.split(',').every((v,i)=>Math.abs(v)<=(i?85:180));

function line(value) {
  const str = typeof value==='string' ? value : value?.polyline;
  return typeof str==='string' ? str.split(';').filter(coord) : [];
}
function parts(tmcs, steps) {
  if (!Array.isArray(tmcs)) return [];
  return tmcs.flatMap(t=>{
    const path=line(t.tmc_polyline || t.polyline);
    if(path.length<2) return [];
    // Require both ends on the same directed step before coloring its road.
    const matched=steps.find(step=>{
      const first=step.points.indexOf(path[0]);
      return first>=0 && step.points.indexOf(path.at(-1),first+1)>first;
    });
    if(!matched) return [];
    const state=t.tmc_status ?? t.status;
    const status=trafficLabels.includes(state) ? state : trafficLabels[Number(state)] || '未知';
    return [{path,status,road:matched.road,direction:matched.direction,window:matched.window,
      meters:Number(t.tmc_distance ?? t.distance)||null}];
  });
}
function roadSteps(steps,totalSeconds) {
  let elapsed=0;
  return steps.map(step=>{
    const duration=Number(step.cost?.duration ?? step.duration);
    const end=elapsed+duration;
    const window=Number.isFinite(elapsed) && duration>0 && end<=totalSeconds ? [elapsed,end] : null;
    elapsed=window ? end : NaN;
    return {points:line(step.polyline),road:step.road_name || step.road || '未命名道路',
      direction:step.orientation || '',window};
  });
}
function geometry(steps) {
  const points=[];
  for (const step of steps) for (const point of line(step.polyline)) {
    if (point!==points.at(-1)) points.push(point);
  }
  return points;
}
// Empty arrays, booleans and whitespace all coerce to zero in JavaScript.
function amount(v) {
  if(typeof v!=='number' && !(typeof v==='string' && v.trim()))return;
  const number=Number(v);
  if(Number.isFinite(number) && number>=0)return number;
}
function stop(s){
  if(s?.name)return {name:s.name,location:coord(s.location)?s.location:undefined};
}
function walkingSteps(steps){
  return steps.map(s=>{
    const location=line(s.polyline)[0],value=s.navi?.walk_type;
    return {type:value==null||value===''?undefined:amount(value),location,
      seconds:amount(s.cost?.duration??s.duration),meters:amount(s.step_distance??s.distance),road:s.road_name||s.road||''};
  });
}
function transit(path) {
  const paths=[],transfers=[],segments=[];
  function append(kind,part,points,name,from,to){
    const seconds=amount(part.cost?.duration ?? part.drivetime ?? part.duration);
    const segment={kind,name,from:stop(from),to:stop(to),meters:amount(part.distance),
      minutes:seconds?Math.ceil(seconds/60):undefined,seconds};
    if(kind==='walk'&&part.steps?.length)segment.walkSteps=walkingSteps(part.steps);
    if(kind==='metro' && /^\d{1,24}$/.test(part.id))segment.lineId=String(part.id);
    if(points.length>1)segment.pathIndex=paths.push(points)-1;
    segments.push(segment);
    if(kind!=='walk')transfers.push([from?.name,name,to?.name].filter(Boolean).join(' → '));
  }
  for(const s of path.segments || []){
    if(s.walking)append('walk',s.walking,geometry(s.walking.steps || []),'步行');
    const bus=s.bus?.buslines?.[0];
    if(bus)append(vehicleKind(bus.type,bus.name),bus,line(bus.polyline),bus.name,bus.departure_stop,bus.arrival_stop);
    if(s.taxi)append('taxi',s.taxi,line(s.taxi.polyline),'出租车',
      {name:s.taxi.startname,location:s.taxi.startpoint},{name:s.taxi.endname,location:s.taxi.endpoint});
    if(s.railway)append('rail',s.railway,line(s.railway.polyline),s.railway.name || '火车',
      s.railway.departure_stop,s.railway.arrival_stop);
  }
  return {paths,segments,transfers,transitLabel:transitLabel({segments}),
    walkingMeters:amount(path.walking_distance),fare:amount(path.cost?.transit_fee ?? path.cost?.price),
    transferCount:transfers.length?transfers.length-1:undefined};
}

export function extractMap(step,data) {
  if(step.tool==='weather'){
    const live=data.lives?.[0],area=live||data.forecasts?.[0];
    if(!area)return null;
    const {city,adcode,reporttime}=area;
    if(live)return {city,adcode,reporttime,weather:live.weather,temperature:live.temperature,wind:live.windpower};
    return {city,adcode,reporttime,days:(area.casts||[]).map(({date,dayweather,nightweather,daytemp,nighttemp,daypower,nightpower})=>
      ({date,dayweather,nightweather,daytemp,nighttemp,daypower,nightpower}))};
  }
  if(step.tool==='lineColors')return Object.fromEntries((data.buslines||[])
    .filter(b=>/^\d{1,24}$/.test(b.id) && /^[a-f\d]{6}$/i.test(b.uicolor))
    .map(b=>[b.id,'#'+b.uicolor.toUpperCase()]));
  if (step.tool==='search' || step.tool==='around') return places(data);
  if (step.tool==='reverse')return data.regeocode?.addressComponent?.adcode || null;
  if (step.tool==='forecast') {
    const {time_infos=[],paths=[]}=data.data || {};
    const slot=time_infos.find(t=>Number(t.starttime)===Number(step.params.firsttime)*1000);
    const choice=slot?.elements?.find(e=>Number(e.restriction)!==1 && /^\d+$/.test(e.pathindex) &&
      paths[e.pathindex] && Number.isFinite(Number(e.duration)) && Number(e.duration)>0);
    if (!choice) return null;
    const route=paths[choice.pathindex];
    if (!(Number(route.distance)>0)) return null;
    const steps=route.steps || [];
    return {minutes:Math.ceil(Number(choice.duration)),meters:Number(route.distance),forecastAt:Number(slot.starttime),
      paths:[geometry(steps)],traffic:parts(choice.tmcs,roadSteps(steps,0)),forecast:true};
  }
  const bus=step.tool==='bus';
  const candidates=bus?data.route?.transits:data.route?.paths;
  const paths=(candidates||[]).map(path=>normalizePath(path,bus,step.tool==='walk')).filter(Boolean);
  const [primary,...alternatives]=paths;
  if(!primary)return null;
  if(alternatives.length)primary.alternatives=alternatives;
  return primary;
}
function normalizePath(path,bus,walk){
  const seconds=Number(path?.cost?.duration ?? path?.duration);
  if (!(seconds>0 && Number(path?.distance)>0)) return null;
  const steps=path.steps || [];
  const route=bus ? transit(path) : {paths:[geometry(steps)]};
  route.seconds=seconds;
  if(walk)route.walkSteps=walkingSteps(steps);
  route.minutes=Math.ceil(seconds/60);
  route.meters=Number(path.distance);
  if(path.cost?.tolls!=null)route.tolls=amount(path.cost.tolls);
  const roads=roadSteps(steps,seconds);
  route.traffic=steps.flatMap((s,index)=>parts(s.tmcs,[roads[index]]));
  return route;
}

export function midpoint(points) {
  const pairs=points.map(p=>p.location.split(',').map(Number));
  return [0,1].map(k=>(pairs.reduce((sum,p)=>sum+p[k],0)/pairs.length).toFixed(6)).join(',');
}

// Interpolate by distance along the returned road, rather than vertex count.
export function along(route,fraction) {
  const path=route.paths.flat().map(x=>x.split(',').map(Number));
  if (!path.length) return null;
  const lengths=path.map(([x,y],i)=>i ? Math.hypot((x-path[i-1][0])*Math.cos(y*Math.PI/180),y-path[i-1][1]) : 0);
  let target=lengths.reduce((a,b)=>a+b,0)*Math.min(1,Math.max(0,fraction));
  for(let i=1;i<path.length;i++) {
    if(lengths[i]>0 && target<=lengths[i]) {
      return path[i].map((v,k)=>(path[i-1][k]+(v-path[i-1][k])*target/lengths[i]).toFixed(6)).join(',');
    }
    target-=lengths[i];
  }
  return path.at(-1).join(',');
}

export function drivingTime(epoch) {
  const china=new Date(epoch+8*3600000);
  return china.toISOString().slice(11,16);
}

export function requestRoute(lookup,from,to,mode,settings,departure,role='拆解') {
  const params={origin:from.location,destination:to.location,show_fields:'cost,polyline'};
  const now=(settings.meeting || settings.ordered) && settings.referenceTime!=null?settings.referenceTime:Date.now();
  const future=departure>now+60000;
  const past=departure<now-60000;
  const title=from.name+' → '+to.name;
  let forecastError='';
  if (mode==='car' && future) {
    if (departure-now<7*86400000) {
      const forecast=lookup('forecast',{
        origin:from.location,destination:to.location,cartype:settings.ev?'1':'0',
        strategy:'1',firsttime:String(Math.floor(departure/60000)*60),count:'1',interval:'1800'
      },'分析','核对 '+drivingTime(departure)+' 出发的预计路况',true);
      if (forecast.value) return {...forecast.value,at:forecast.at,from,to,mode,departure};
      forecastError=forecast.error || '此时段暂无可用预测';
    } else forecastError='超出未来七天的预测范围';
  }
  if (mode==='car') {
    if(settings.direct)params.strategy='32';
    params.cartype=settings.ev?'1':'0';
    params.show_fields+=',tmcs';
    if (settings.avoid) params.strategy='33';
    if(settings.routeStrategy)params.strategy=settings.routeStrategy;
  }
  if (mode==='bus') {
    const city=p=>p.citycode || p.adcode || p.city || lookup('reverse',{location:p.location,extensions:'base'},role,'确认公交所在城市',true).value;
    params.city1=city(from);
    params.city2=city(to);
    if (!params.city1 || !params.city2) return null;
    if(settings.routeStrategy)params.strategy=settings.routeStrategy;
    if(settings.meeting || settings.ordered){
      params.date=new Date(departure+8*3600000).toISOString().slice(0,10);
      params.time=drivingTime(departure).replace(':','-');
    }
  }
  if(mode==='walk'&&settings.ordered){
    params.alternative_route='3';
    params.show_fields+=',navi';
    if(settings.journey?.cold||settings.journey?.safety?.length)params.isindoor='1';
  }
  if (mode==='walk' || mode==='car') {
    if (from.id) params.origin_id=from.id;
    if (to.id) params.destination_id=to.id;
  }
  const {value,at}=lookup(mode,params,role,'核算 '+title,true);
  if(!value) return null;
  const {alternatives,...route}=value;
  const scheduled=mode==='bus' && (settings.meeting || settings.ordered) && (future || past);
  const enrich=r=>({...r,at,from,to,mode,departure,forecastError,scheduled,
    traffic:future || past ? [] : r.traffic,reference:!scheduled && (future || past)});
  const include=settings.meeting || settings.ordered || settings.direct && !future && !past;
  return {...enrich(route),alternatives:include?(alternatives||[]).map(enrich):[]};
}
