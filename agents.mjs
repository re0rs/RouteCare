import {applyFields,chinaDate,times} from './intent.mjs';
import {along,midpoint,requestRoute} from './directions.mjs';
import {distance} from './web/model.js';

const minute=60000;
export const modelEnabled=()=>Boolean(process.env.ROUTECARE_MODEL_URL && process.env.ROUTECARE_MODEL);
export async function consultModel(step,signal) {
  const plan=step.tool==='decompose';
  const instruction=plan
    ? '你是出行任务拆解 Agent。从用户本次输入提取变化，用 JSON 返回明确指定的字段。可用 origin,destination,via,city,mode(car/walk/bus/ride),meeting,people([{name,origin,mode,time}]),ev,range,reserve,target,chargeMinutes,stay,deadline,time(24小时 HH:mm),date(YYYY-MM-DD),priority(少等/总耗时/均衡/最远/成员名字),avoid,compare。距离单位公里，停留单位分钟。只输出有依据的字段，禁止虚构地点和时长。'
    : '你是沿途分析 Agent，只决定本次沿途查询。根据用户的需求、行程长度和可用交通方式，返回 JSON {interests:数组,along:布尔值,compare:布尔值}。兴趣从餐厅、咖啡、商场、景点、老街、充电站、服务区、停车场选择，按需求决定是否查沿途及未来时间，不臆造实况。';
  const headers={'Content-Type':'application/json'};
  if (process.env.ROUTECARE_MODEL_KEY) headers.Authorization='Bearer '+process.env.ROUTECARE_MODEL_KEY;
  const response=await fetch(process.env.ROUTECARE_MODEL_URL,{
    method:'POST',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),headers,
    body:JSON.stringify({model:process.env.ROUTECARE_MODEL,response_format:{type:'json_object'},
      messages:[{role:'system',content:instruction},{role:'user',content:JSON.stringify(step.params)}]})
  });
  if(!response.ok) throw Error('模型调用失败');
  const result=JSON.parse((await response.json()).choices[0].message.content);
  if(!result || typeof result!=='object' || Array.isArray(result)) throw Error('模型响应格式无效');
  delete result.point;
  if (plan) return result;
  return {interests:result.interests,along:result.along,compare:result.compare};
}

function unique(rows) {
  return [...new Map(rows.map(p=>[p.id || p.location,p])).values()];
}
function nearby(lookup,location,keywords,radius,role='分析') {
  const result=lookup('around',{location,keywords,radius:String(radius),page_size:'12',show_fields:'navi'},
    role,'查找附近的'+keywords,true);
  return unique(result.value || []);
}
function resolve(lookup,i,key,name) {
  if (i.locations?.[key]) return i.locations[key];
  const params={keywords:name,page_size:'8',show_fields:'navi'};
  if(i.city) params.region=i.city;
  const records=lookup('search',params,'拆解','确认位置 · '+name).value;
  const exact=records.filter(p=>p.name===name);
  const matches=exact.length ? exact : records;
  if(!matches.length) throw {status:'partial',message:'没有找到“'+name+'”，请补充城市或修改地点。'};
  if (matches.length>1 && (!i.city || !matches[0].city.includes(i.city) || !exact.length)) {
    throw {status:'question',message:'请确认“'+name+'”的位置',choices:matches.slice(0,6),choiceKey:key};
  }
  return matches[0];
}
function point(place) {
  const [lng,lat]=place.location.split(',').map(Number);
  return {lng,lat};
}
function routeReport(person,legs,stopMinutes=0) {
  if (legs.some(l=>!l)) return {person,legs:legs.filter(Boolean),unknown:true};
  const minutes=legs.reduce((t,l)=>t+l.minutes,stopMinutes);
  return {person,legs,minutes,stopMinutes,meters:legs.reduce((s,l)=>s+l.meters,0),
    straight:Math.round(distance(point(legs[0].from),point(legs.at(-1).to))),
    arrival:legs[0].departure+minutes*minute};
}
function evaluate(place,reports,i) {
  if (reports.some(r=>r.unknown)) return {place,reports,unknown:true,reason:'缺少可用的分段路线'};
  const costs=reports.map(r=>r.minutes),arrivals=reports.map(r=>r.arrival);
  const longest=Math.max(...costs),latest=Math.max(...arrivals);
  const deadline=times(i).deadline;
  const issues=[];
  if(i.limit && longest>i.limit) issues.push('超过个人上限 '+(longest-i.limit)+' 分钟');
  if(deadline && latest>deadline) issues.push('预计迟到 '+Math.ceil((latest-deadline)/minute)+' 分钟');
  return {place,reports,longest,latest,total:costs.reduce((a,b)=>a+b,0),
    spread:longest-Math.min(...costs),wait:Math.ceil((latest-Math.min(...arrivals))/minute),reason:issues.join('，')};
}
function rank(option,i) {
  const focus=option.reports.find(r=>i.priority===r.person.name);
  if (focus) return focus.minutes;
  if (i.priority==='总耗时') return option.total;
  if (i.priority==='少等') return option.wait;
  if (i.priority==='均衡') return option.spread;
  return option.longest;
}

function meetingOptions(i,lookup) {
  const {deadline,departure}=times(i);
  const people=i.people.map((p,index)=>({...p,place:resolve(lookup,i,'person'+index,p.origin)}));
  const center=midpoint(people.map(p=>p.place));
  const locations=i.destination ? [resolve(lookup,i,'destination',i.destination)] :
    unique(['购物中心','步行街'].flatMap(keyword=>nearby(lookup,center,keyword,6000,'拆解')
      .filter(p=>!/停车场|卫生间|售票|充电站/.test(p.name)).slice(0,2))).slice(0,3);
  return locations.map(place=>{
    const reports=people.map(person=>{
      const explicit=person.time || i.time;
      let start=person.time ? times({...i,time:person.time}).departure : departure;
      let leg=requestRoute(lookup,person.place,place,person.mode,i,start);
      if(leg && !explicit && deadline) {
        start=deadline-leg.minutes*minute;
        if(person.mode==='car' && start>Date.now()+minute) leg=requestRoute(lookup,person.place,place,person.mode,i,start,'分析');
        if(leg) leg={...leg,departure:start,suggested:true};
      }
      return routeReport(person,[leg]);
    });
    return evaluate(place,reports,i);
  });
}

function chargePlan(i,lookup,origin,destination,departure,baseline) {
  const budget=i.range-i.reserve;
  const charging={budget,range:i.range,reserve:i.reserve,stations:[],stops:[]};
  const legs=[],visited=new Set();
  let start=origin,available=budget,remaining=baseline,stopMinutes=0;
  while(remaining && remaining.meters>available*1000) {
    if(legs.length>=5) {charging.issue='本轮补能查询已到上限，剩余路段待核实';break;}
    const candidates=[];
    for (const fraction of [.8,.52]) {
      const anchor=along(remaining,available*1000/remaining.meters*fraction);
      if(!anchor) break;
      const stations=nearby(lookup,anchor,'充电站',9000).filter(s=>!visited.has(s.location) && /充电|超充/.test(s.name+' '+s.type));
      for (const station of stations.slice(0,3)) {
        if(candidates.some(c=>c.station.location===station.location)) continue;
        const leg=requestRoute(lookup,start,station,'car',i,departure,'分析');
        const km=leg ? leg.meters/1000 : null;
        const feasible=km!=null && km<=available && km>0;
        const info={station,km,feasible,remaining:km!=null ? available+i.reserve-km : null,from:start.name};
        charging.stations.push(info);
        if(feasible) candidates.push({...info,leg});
      }
      if(candidates.length) break;
    }
    let choice;
    for(const c of candidates) {
      const nextDeparture=departure+(c.leg.minutes+(i.chargeMinutes||0))*minute;
      const next=requestRoute(lookup,c.station,destination,'car',i,nextDeparture,'分析');
      if(next && next.meters<remaining.meters) {
        choice={...c,next,nextDeparture};break;
      }
    }
    if(!choice) {charging.issue='已查范围内缺少可达且能接续的充电站，请提前补能或调整路线。';break;}
    const stop={station:choice.station,remaining:choice.remaining,backup:null};
    const other=candidates.find(c=>c.station.location!==choice.station.location);
    if(other) {
      const fallback=requestRoute(lookup,choice.station,other.station,'car',i,departure+choice.leg.minutes*minute,'分析');
      if(fallback && fallback.meters+choice.leg.meters<=available*1000) {
        stop.backup={name:other.station.name,extra:fallback.meters/1000};
      }
    }
    legs.push(choice.leg);
    charging.stops.push(stop);
    if(!i.target || !i.chargeMinutes || i.target<=i.reserve) {
      charging.issue='请补充充电后目标续航和预计充电分钟数，再核验后续路段。';break;
    }
    visited.add(choice.station.location);
    start=choice.station;available=i.target-i.reserve;stopMinutes+=i.chargeMinutes;
    remaining=choice.next;departure=choice.nextDeparture;
  }
  if (!charging.issue) legs.push(remaining);
  return {charging,legs,stopMinutes};
}

function singleOptions(i,lookup) {
  const {departure}=times(i);
  const origin=resolve(lookup,i,'origin',i.origin);
  const destination=resolve(lookup,i,'destination',i.destination);
  const person={name:'我',place:origin,origin:i.origin,mode:i.mode};
  const baseline=requestRoute(lookup,origin,destination,i.mode,i,departure);
  if(!baseline) return [evaluate(destination,[routeReport(person,[null])],i)];
  const via=i.via && resolve(lookup,i,'via',i.via);
  const legs=[];
  let start=origin,depart=departure,stopMinutes=0;
  let range=i.range,charging;
  for(const end of [via,destination].filter(Boolean)) {
    const direct=!via ? baseline : requestRoute(lookup,start,end,i.mode,i,depart,'分析');
    if (!direct) {legs.push(null);break;}
    if(i.ev) {
      const plan=chargePlan({...i,range},lookup,start,end,depart,direct);
      charging ??= {stations:[],stops:[],reserve:i.reserve,budget:i.range-i.reserve};
      charging.stations.push(...plan.charging.stations);
      charging.stops.push(...plan.charging.stops);
      legs.push(...plan.legs);
      if(plan.charging.issue) {charging.issue=plan.charging.issue;break;}
      range=(plan.legs.length>1?i.target:range)-plan.legs.at(-1).meters/1000;
      charging.remaining=range;
      stopMinutes+=plan.stopMinutes;
    } else legs.push(direct);
    if (end===via) {
      start=end;
      stopMinutes+=i.stay || 30;
      depart=departure+(legs.reduce((sum,l)=>sum+l.minutes,0)+stopMinutes)*minute;
    }
  }
  const report=routeReport(person,charging?.issue ? [...legs,null] : legs,stopMinutes);
  const option=evaluate(destination,[report],i);
  if (charging) option.charging=charging;
  if(via && !report.unknown) option.detour={minutes:report.minutes-stopMinutes-baseline.minutes,meters:report.meters-baseline.meters};
  return [option];
}

function analyzeRoute(i,option,lookup) {
  const facilities=[],alerts=[];
  const reports=option.reports;
  for (const r of reports) {
    for(const leg of r.legs) {
      if(leg.forecastError) alerts.push(leg.forecastError+'，按当前耗时试排');
      const busy=leg.traffic.filter(t=>/拥堵/.test(t.status));
      if(busy.length) alerts.push(r.person.name+' · '+(leg.forecast?'预测':'当前')+'拥堵涉及 '+[...new Set(busy.map(t=>t.road))].slice(0,3).join('、'));
    }
  }
  if(option.charging) alerts.push('续航按仪表估算，充电兼容性、开放状态、排队时间与实时空枪待核实。');
  const interests=i.interests.length ? i.interests : i.meeting ? ['餐厅','商场'] : [];
  for(const tag of interests) {
    const anchors=i.along ? reports.flatMap((r,index)=>r.legs.map(leg=>({center:along(leg,.5),index}))) : [{center:option.place.location}];
    for(const {center,index} of anchors.slice(0,6)) {
      if(!center) continue;
      const pois=nearby(lookup,center,tag,tag==='充电站'?5000:1500);
      for(const p of pois.slice(0,3)) facilities.push({...p,tag,index});
    }
  }
  return {facilities:unique(facilities),alerts:[...new Set(alerts)]};
}

function missing(i) {
  if(i.meeting) {
    if(i.people.length<2 || i.people.some(p=>!p.origin)) return '请在出行条件里填好至少两个人的出发地和交通方式。';
    if(i.ev) return '请先单独核验电车补能路线，再计算会合方案。';
  } else if(!i.origin || !i.destination) return '请补充出发地和目的地，或在出行条件中填写。';
  if(i.ev && (!i.range || i.reserve==null || i.range<=i.reserve)) return '请填写仪表剩余续航和希望保留的公里数，剩余续航需高于保留值。';
  if(i.time && i.deadline && i.time>=i.deadline) return '请核对当天的出发和到达时刻。';
}

// Replay a deterministic planning turn from persisted tool observations.
// Yield at the first missing dependency. The worker owns all network and writes.
export function planMission(job) {
  const errors=new Set();
  let expires=Infinity;
  function lookup(tool,params,role,label,optional=false) {
    const key=tool+':'+JSON.stringify(params);
    const record=job.evidence[key];
    const ttl=({car:2,bus:10,ride:15,walk:15,forecast:10,search:30,around:30})[tool] || 1440;
    if(!record || record.at+ttl*minute<=Date.now()) {
      throw {message:role+' · '+label,step:{key,tool,params,role,label,optional}};
    }
    if(record.error) errors.add(record.error);
    expires=Math.min(expires,record.at+ttl*minute);
    return record;
  }
  try {
    let i=job.intent;
    if(modelEnabled() && job.modelInput && !job.demo) {
      const input={text:job.modelInput,today:chinaDate(job.created)};
      const instructions=lookup('decompose',input,'拆解','提取出行目标与约束',true);
      const analysis=lookup('analyze',{...input,mode:i.mode,meeting:!!i.meeting},'分析','选择沿途查询内容',true);
      try {
        i=applyFields(applyFields(i,instructions.value),analysis.value);
        i=applyFields(i,job.manual);
      } catch {errors.add('模型字段无效，使用本地解析');}
      job.intent=i;job.modelInput=null;
    }
    const question=missing(i);
    if(question) return {status:'question',message:question};
    const options=i.meeting ? meetingOptions(i,lookup) : singleOptions(i,lookup);
    if(!options.length) return {status:'partial',message:[...errors,'未找到合适的会合入口，请指定地点。'].join(' · ')};
    const valid=options.filter(o=>!o.reason).sort((a,b)=>rank(a,i)-rank(b,i)||a.total-b.total);
    const best=valid[0] || options[0];
    const report=analyzeRoute(i,best,lookup);
    const compare=[];
    if(i.compare && !i.meeting && !i.via && i.mode==='car' && !best.charging?.stops.length && !best.unknown) {
      const leg=best.reports[0].legs[0];
      const later=requestRoute(lookup,leg.from,leg.to,'car',i,leg.departure+30*minute,'分析');
      if(later) compare.push({at:later.departure,minutes:later.minutes,arrival:later.departure+later.minutes*minute,
        forecast:!!later.forecast,error:later.forecastError});
    }
    const recommendation=options.indexOf(best);
    const draft={options,recommendation,...report,compare,expires,errors:[...errors]};
    const status=valid.length ? 'ready' : options.some(o=>o.unknown) ? 'partial' : 'conflict';
    let message=best.charging?.issue || best.reason || '已核算各段路程和到达时间';
    if(i.meeting && valid.length) {
      message='推荐 '+best.place.name+'，最长 '+best.longest+' 分钟，耗时差 '+best.spread+' 分钟';
      if(valid.length>1) message+='。与 '+valid[1].place.name+' 相比，合计用时相差 '+Math.abs(best.total-valid[1].total)+' 分钟。';
    }
    return {status,message,draft};
  } catch(result) {
    if(result.step || result.status) return result;
    throw result;
  }
}
