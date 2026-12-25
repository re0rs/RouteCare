import {places} from './walk-plan.mjs';

export const trafficLabels = ['未知','畅通','缓行','拥堵','严重拥堵'];
export const coord = value => typeof value==='string' &&
  /^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?$/.test(value) &&
  value.split(',').every((v,i)=>Math.abs(v)<=(i?85:180));

function line(value) {
  const str = typeof value==='string' ? value : value?.polyline;
  return typeof str==='string' ? str.split(';').filter(coord) : [];
}
function parts(tmcs, road, direction) {
  if (!Array.isArray(tmcs)) return [];
  return tmcs.flatMap(t=>{
    const path=line(t.tmc_polyline || t.polyline);
    const state=t.tmc_status ?? t.status;
    const status=trafficLabels.includes(state) ? state : trafficLabels[Number(state)] || '未知';
    return path.length>1 ? [{path,status,road,direction,meters:Number(t.tmc_distance)||null}] : [];
  });
}
function geometry(steps) {
  const points=[];
  for (const step of steps) for (const point of line(step.polyline)) {
    if (point!==points.at(-1)) points.push(point);
  }
  return points;
}
function transit(path) {
  const paths=[], transfers=[];
  for (const s of path.segments || []) {
    if (s.walking) paths.push(geometry(s.walking.steps || []));
    const bus=s.bus?.buslines?.[0];
    if (bus) {
      paths.push(line(bus.polyline));
      transfers.push([bus.departure_stop?.name,bus.name,bus.arrival_stop?.name].filter(Boolean).join(' → '));
    }
  }
  return {paths:paths.filter(p=>p.length>1),transfers};
}

export function extractMap(step,data) {
  if (step.tool==='search' || step.tool==='around') return places(data);
  if (step.tool==='forecast') {
    const {time_infos=[],paths=[]}=data.data || {};
    const slot=time_infos.find(t=>Math.abs(Number(t.starttime)/1000-step.params.firsttime)<60);
    const choice=slot?.elements?.find(e=>Number(e.restriction)!==1 && paths[e.pathindex] && Number(e.duration)>0);
    if (!choice) return null;
    const route=paths[choice.pathindex];
    if (!(Number(route.distance)>0)) return null;
    return {minutes:Math.ceil(Number(choice.duration)),meters:Number(route.distance),
      paths:[geometry(route.steps || [])],traffic:parts(choice.tmcs,'预测路段',''),forecast:true};
  }
  const bus=step.tool==='bus';
  const path=bus ? data.route?.transits?.[0] : data.route?.paths?.[0];
  const seconds=Number(path?.cost?.duration ?? path?.duration);
  if (!(seconds>0 && Number(path?.distance)>0)) return null;
  const steps=path.steps || [];
  const route=bus ? transit(path) : {paths:[geometry(steps)]};
  route.minutes=Math.ceil(seconds/60);
  route.meters=Number(path.distance);
  route.traffic=steps.flatMap(s=>parts(s.tmcs,s.road_name || s.road || '未命名道路',s.orientation || ''));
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
  const future=departure>Date.now()+60000;
  const title=from.name+' → '+to.name;
  let forecastError='';
  if (mode==='car' && future) {
    if (departure-Date.now()<7*86400000) {
      const forecast=lookup('forecast',{
        origin:from.location,destination:to.location,cartype:settings.ev?'1':'0',
        strategy:'1',firsttime:String(Math.floor(departure/60000)*60),count:'1',interval:'1800'
      },'分析','核对 '+drivingTime(departure)+' 出发的预计路况',true);
      if (forecast.value) return {...forecast.value,at:forecast.at,from,to,mode,departure};
      forecastError=forecast.error || '此时段暂无可用预测';
    } else forecastError='超出未来七天的预测范围';
  }
  if (mode==='car') {
    params.cartype=settings.ev?'1':'0';
    params.show_fields+=',tmcs';
    if (settings.avoid) params.strategy='33';
  }
  if (mode==='bus') {
    params.city1=from.adcode || from.city;
    params.city2=to.adcode || to.city;
    if (!params.city1 || !params.city2) return null;
  }
  if (mode==='walk' || mode==='car') {
    if (from.id) params.origin_id=from.id;
    if (to.id) params.destination_id=to.id;
  }
  const {value,at}=lookup(mode,params,role,'核算 '+title);
  if(!value) return null;
  return {...value,at,from,to,mode,departure,forecastError,
    traffic:future ? [] : value.traffic,reference:future};
}
