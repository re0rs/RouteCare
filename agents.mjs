import {applyFields,chinaDate,discoverySpec,modes,times} from './intent.mjs';
import {interpretTurn,modelContext} from './conversation.mjs';
import {along,midpoint,requestRoute,drivingTime} from './directions.mjs';
import {distance} from './web/model.js';
import {agentTools,modelEnabled} from './model-client.mjs';
import {waypointKey,travelLabels} from './web/itinerary.js';

const minute=60000;
export const queryBudget=64;
function blocked(message) {
  throw {status:'blocked',message};
}
function ask(message) {
  throw {status:'question',message};
}
function selected(response,options) {
  if(response?.action==='ask' && typeof response.question==='string' && response.question.trim()) ask(response.question.slice(0,300));
  if(response?.action!=='choose' || !Number.isInteger(response.index) || !options[response.index])
    blocked('Agent 未选择有效的高德候选，请重试。');
  return options[response.index];
}

// Only indexed, verified places may be chosen. Search parameters come from the agent.
function discover(i,lookup,spec) {
  const {keywords,radius,anchor}=spec;
  let location;
  if(anchor==='center' && i.meeting) {
    location=midpoint(i.people.map((p,n)=>resolve(lookup,i,'person'+n,p.origin)));
  } else if(anchor==='route' && i.origin && i.destination && !i.roundTrip) {
    const from=resolve(lookup,i,'origin',i.origin),to=resolve(lookup,i,'destination',i.destination);
    const route=i.mode==='auto'?orderedOption({...i,via:'',waypoints:[],legModes:null},lookup,times(i).departure).reports[0].legs[0]:
      requestRoute(lookup,from,to,i.mode,i,times(i).departure);
    if(route) location=along(route,.5);
  } else if(['origin','destination'].includes(anchor) && i[anchor]) {
    location=resolve(lookup,i,anchor,i[anchor]).location;
  }
  if(!location) ask('请指定查找候选地点的参考位置。');
  const pool=unique(keywords.flatMap(k=>nearby(lookup,location,k,radius,'分析','查找附近的'+k,i.meeting)
    .slice(0,i.meeting?12:4)));
  return i.meeting?pool:pool.slice(0,6);
}

// Screen the whole POI pool before spending the route budget. A place can
// only enter the comparison by reference to a provider result from this turn.
function screenPlaces(job,i,lookup,spec,pool){
  if(!pool.length)return [];
  const places=pool.map(({name,type,address,tag,hours},index)=>({index,name,type,address,tag,hours}));
  const params={request:job.text,history:job.history?.slice(-4),priority:i.priority,keywords:spec.keywords,places};
  const reply=lookup('screenPlaces',params,'规划 Agent','按活动要求核对候选地点和服务类型').value;
  if(reply?.action==='ask' && reply.question)ask(String(reply.question).slice(0,300));
  const indices=reply?.indices;
  if(reply?.action!=='choose' || !Array.isArray(indices) || new Set(indices).size!==indices.length ||
    indices.some(index=>!Number.isInteger(index)||!pool[index]))blocked('Agent 返回的地点筛选结果无效，请重试。');
  return meetingCandidates(i,indices.map(index=>pool[index]),spec);
}

function transportFacts(l){
  return {transitLabel:l.transitLabel,transfers:l.transfers,walkingMeters:l.walkingMeters,transferCount:l.transferCount,
    fare:l.fare,tolls:l.tolls};
}
function observations(options) {
  return options.map((o,index)=>({
    index,infeasible:!!(o.unknown || o.reason),issue:o.charging?.issue || o.reason,
    place:o.candidate?.name || o.place.name,address:(o.candidate||o.place).address,
    totalMinutes:o.total,longest:o.longest,wait:o.wait,spread:o.spread,slack:o.slack,
    activitySlack:o.onward?.slack,remainingKm:o.charging?.remaining,
    routes:o.reports.map(r=>({person:r.person.name,mode:r.person.mode,departure:r.legs[0] && drivingTime(r.legs[0].departure),minutes:r.minutes,meters:r.meters,
      arrival:r.arrival?drivingTime(r.arrival):null,stopMinutes:r.stopMinutes,basis:r.basis,
      legs:r.legs.map(l=>({from:l.from.name,to:l.to.name,mode:l.mode,minutes:l.minutes,reference:l.reference,forecast:l.forecast,...transportFacts(l),
        congestion:[...new Set(l.traffic.filter(p=>p.status==='拥堵'||p.status==='严重拥堵').map(p=>p.road))].slice(0,5)}))
    }))
  }));
}

function missingMeetingDate(i){
  if(!i.meeting || i.date)return '';
  const clock=i.people.map(p=>p.time||i.time).filter(Boolean);
  if(clock.length)return '请复核会合日期，并为已给出的时刻填写全组 date。相对日期按 calendar 换算，未指定日期且时刻未过可用今天。时刻已经过去且原文无法判断日期时请询问用户。';
  return '';
}

function infer(job,lookup) {
  if(!job.modelInput) return;
  const at=job.revisionAt || job.created;
  const params={request:job.text,text:job.modelInput,now:new Date(at+8*3600000).toISOString().slice(0,16),
    calendar:{today:chinaDate(at),tomorrow:chinaDate(at+86400000),dayAfterTomorrow:chinaDate(at+2*86400000)},
    ...modelContext(job),history:job.history?.slice(-8),revision:job.rev};
  let result=lookup('decompose',params,'规划 Agent','理解出行要求，选择查询工具').value;
  try {
    if(!['plan','ask'].includes(result?.action) || (result.action==='plan' && !result.fields)) throw Error();
    const patch=result.fields || {};
    if(typeof patch!=='object' || Array.isArray(patch)) throw Error();
    let next=interpretTurn(job,job.intent,result);
    const gap=missing(next)||missingMeetingDate(next);
    if(result.action==='plan' && gap && !next.nearby) {
      const repair=lookup('decompose',{...params,proposed:patch,validation:gap,
        instruction:'请修正为完整的 fields。若用户委托你选地点则发起 discovery，缺少用户必须提供的信息才 ask。'},
        '规划 Agent','复核缺失条件或补充检索工具').value;
      if(!['plan','ask'].includes(repair?.action)) throw Error();
      next=interpretTurn(job,next,repair);
      result=repair;
      if(result.action==='plan' && missingMeetingDate(next) &&
        next.people.some(p=>(p.time||next.time) && (p.time||next.time)<drivingTime(at))){
        result={action:'ask',question:'出发时刻已过，请确认会合日期。'};
      }
    }
    job.intent=next;
  } catch(error) {
    if(error.step || error.status) throw error;
    blocked('Agent 返回的规划条件无效，请重试或补充条件。');
  }
  job.history=[...(job.history || []),{role:'user',text:job.modelInput}].slice(-12);
  job.modelInput=null;job.manual=null;
  if(result.action==='ask') ask(typeof result.question==='string' && result.question.trim()?result.question.slice(0,300):'请补充出行要求。');
}

// The agent selects the option and evidence. Numerical claims come only from verified legs.
function explain(option,basis) {
  const r=option.reports[0];
  const facts={
    slack:option.slack!=null && '距时限还有 '+option.slack+' 分钟',
    wait:option.reports.length>1 && '最早到的人等 '+option.wait+' 分钟',
    spread:option.reports.length>1 && '各人耗时相差 '+option.spread+' 分钟',
    longest:option.reports.length>1 && '最长用时 '+option.longest+' 分钟',
    remainingKm:option.charging?.remaining!=null && '预计剩余续航 '+option.charging.remaining.toFixed(1)+' 公里',
    meters:option.reports.length===1 && '实际路线 '+(r.meters/1000).toFixed(1)+' 公里',
    stopMinutes:r.stopMinutes && '含停留 '+r.stopMinutes+' 分钟',
    totalMinutes:(option.reports.length>1?'全组合计 ':'总计 ')+option.total+' 分钟'
  };
  return Object.hasOwn(facts,basis) && facts[basis] || '';
}

function compareTimes(i,best,lookup) {
    const compare=[];
    if(i.compareMinutes && !i.meeting && !best.unknown) {
      const original=best.reports[0];
      const at=original.legs[0].departure+i.compareMinutes*minute;
      const [option]=singleOptions(i,lookup,at);
      const later=option.reports[0];
      const c={at,option,unknown:!!option.unknown};
      if(!option.unknown) {
        const geometry=r=>r.legs.every(l=>l.paths.some(p=>p.length>1)) ? JSON.stringify(r.legs.map(l=>l.paths)) : null;
        const before=geometry(original),after=geometry(later);
        Object.assign(c,{minutes:later.minutes,arrival:later.arrival,forecast:later.legs.every(l=>l.forecast),
          travelDelta:(later.minutes-later.stopMinutes)-(original.minutes-original.stopMinutes),
          arrivalDelta:Math.round((later.arrival-original.arrival)/minute),samePath:before && after ? before===after : null});
      }
      compare.push(c);
    }

    return compare;
}
// A form submission specifies both endpoints. Preserve the provider's ordering for the user to compare.
function directRoutes(i,lookup){
  const [best]=singleOptions(i,lookup);
  const report=best.reports[0];
  const first=report.legs[0];
  const options=[best];
  if(first && !i.via && !i.roundTrip && !best.ordered && i.mode!=='auto'){
    for(const leg of first.alternatives||[]){
      options.push(evaluate(best.place,[routeReport(report.person,[leg])],i));
    }
    delete first.alternatives;
  }
  const valid=options.filter(o=>!o.unknown && !o.reason);
  return {options,best,active:i,valid,recommendation:0,
    compare:compareTimes(i,best,lookup),report:analyzeRoute(i,best,lookup)};
}

function decideRoute(job,i,lookup) {
  let spec=i.discovery;
  for(let pass=0;pass<2;pass++) {
    let options=[],screening;
    if(spec) {
      const places=discover(i,lookup,spec);
      const candidates=i.meeting?screenPlaces(job,i,lookup,spec,places):places;
      if(i.meeting)screening={found:places.length,compared:candidates.length};
      const meetings=i.meeting?meetingOptions(i,lookup,candidates,job):null;
      options=candidates.map((place,index)=>{
        const option=meetings?meetings[index]:singleOptions(applyFields(i,{point:{...place,key:spec.target}}),lookup)[0];
        return {...option,candidate:place,candidateKey:spec.target};
      });
    } else options=i.meeting?meetingOptions(i,lookup,[resolve(lookup,i,'destination',i.destination)],job):singleOptions(i,lookup);

    const details=options.map(option=>{
      const active=option.candidate?applyFields(i,{point:{...option.candidate,key:option.candidateKey}}):i;
      const report=option.unknown || option.reason?{facilities:[],alerts:[]}:analyzeRoute(active,option,lookup);
      return {report,compare:compareTimes(active,option,lookup)};
    });
    const {locations,...conditions}=i;
    const params={request:job.text,history:job.history?.slice(-6),conditions,discovery:spec,
      details:details.map(({report,compare})=>({alerts:report.alerts,
        facilities:report.facilities.slice(0,10).map(({name,tag})=>({name,tag})),
        compare:compare.map(c=>({time:drivingTime(c.at),minutes:c.minutes,travelDelta:c.travelDelta,arrivalDelta:c.arrivalDelta,slack:c.option.slack,forecast:c.forecast}))})),
      canSearch:!!spec && pass===0,options:observations(options),revision:job.rev};
    const result=lookup('analyze',params,'分析 Agent','根据实测路线核对约束与候选').value;
    if(result?.action==='search') {
      if(!params.canSearch || spec.target!==result.discovery?.target) ask('候选检索无法继续，请指定一个地点或调整范围。');
      try {spec=discoverySpec(result.discovery);} catch {blocked('Agent 补查条件无效。');}
      continue;
    }
    if(!options.length) {
      if(result?.action==='ask') selected(result,options);
      return {status:'partial',message:'在当前搜索范围未找到可用地点，请调整条件。'};
    }
    const valid=options.filter(o=>!o.unknown && !o.reason);
    const best=valid.length?selected(result,options):options[0];
    if(valid.length && !valid.includes(best)) blocked('Agent 选择了未通过硬条件校验的路线，已停止推荐。');
    const recommendation=options.indexOf(best);
    const active=best.candidate?applyFields(i,{point:{...best.candidate,key:best.candidateKey}}):i;
    const reason=valid.length?explain(best,result.basis):'';
    return {options,best,active,recommendation,reason,valid,basis:result?.basis,screening,...details[recommendation]};
  }
}

function unique(rows) {
  return [...new Map(rows.map(p=>[p.id || p.location,p])).values()];
}
function nearby(lookup,location,keywords,radius,role='分析',label='查找附近的'+keywords,business=false) {
  const result=lookup('around',{location,keywords,radius:String(radius),page_size:'12',show_fields:business?'navi,business':'navi'},
    role,label,true);
  return unique(result.value || []);
}
function searchPlaces(job,i,lookup){
  const center=resolve(lookup,i,'origin',i.origin);
  const {keywords,radius}=i.nearby;
  const matches=keywords.flatMap(keyword=>{
    const params={location:center.location,keywords:keyword,radius:String(radius),page_size:'12',show_fields:'navi',sortrule:'distance'};
    return lookup('around',params,'地点检索','在'+center.name+'附近查找'+keyword).value;
  });
  const items=unique(matches).slice(0,10);
  const message=items.length?'找到 '+items.length+' 个地点':'这个范围内没有匹配的地点，可以扩大范围或换个类别。';
  job.context={places:items,center:center.name,nearby:i.nearby};
  return {status:items.length?'ready':'partial',message,places:{items,center,keywords,radius}};
}
function resolve(lookup,i,key,name) {
  if (i.locations?.[key]) return i.locations[key];
  const params={keywords:name,page_size:'8',show_fields:'navi'};
  if(i.city) params.region=i.city;
  const records=lookup('search',params,'拆解','确认位置 · '+name).value;
  const exact=records.filter(p=>p.name===name);
  const matches=exact.length ? exact : records;
  if(!matches.length) throw {status:'partial',message:'没有找到“'+name+'”，请补充城市或修改地点。'};
  if (matches.length>1) {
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
  return {place,reports,longest,latest,total:costs.reduce((a,b)=>a+b,0),slack:deadline?Math.floor((deadline-latest)/minute):null,
    spread:longest-Math.min(...costs),wait:Math.ceil((latest-Math.min(...arrivals))/minute),reason:issues.join('，')};
}
function memberVehicle(i,p) {
  const marked=i.people.filter(person=>person.ev);
  const soleDriver=i.people.filter(person=>person.mode==='car').length===1;
  if(!p.ev && !(i.ev && !marked.length && soleDriver && p.mode==='car')) return {...i,ev:false};
  // A single vehicle can use the range supplied in the original request.
  const car={...i,ev:true};
  for(const k of ['range','reserve','target','chargeMinutes']) car[k]=p[k] ?? (marked.length<=1?i[k]:undefined);
  return car;
}

// Limit the number of complete comparisons, never the available modes for a particular member.
// The bound uses the original turn budget so persisted task replays visit the same candidates.
function meetingCandidates(i,places,spec) {
  const perPlace=i.people.reduce((sum,p)=>sum+(p.mode?1:modes.length)+
    (i.deadline && !i.time && !p.time?2:0)+(i.time || p.time?1:0),0);
  const available=queryBudget-i.people.length-spec.keywords.length-6;
  return places.slice(0,Math.min(6,Math.max(1,Math.floor(available/perPlace))));
}

function memberRoute(i,lookup,person,place) {
  const {deadline,departure}=times(i);
  const explicit=person.time || i.time;
  let start=person.time ? times({...i,time:person.time}).departure : departure;
  const vehicle=person.automatic?{...i,ev:false}:memberVehicle(i,person);
  function travel(at,role) {
    const leg=requestRoute(lookup,person.place,place,person.mode,vehicle,at,role);
    if(!leg || !vehicle.ev) return routeReport(person,[leg]);
    const plan=chargePlan(vehicle,lookup,person.place,place,at,leg);
    const report=routeReport(person,plan.charging.issue ? [...plan.legs,null] : plan.legs,plan.stopMinutes);
    return {...report,charging:plan.charging};
  }
  let report=travel(start,'拆解');
  if(!report.unknown && !explicit && deadline) {
    for(let check=0;check<3;check++) {
      start=Math.max(i.referenceTime,deadline-report.minutes*minute);
      report=travel(start,'分析');
      if(report.unknown || report.arrival<=deadline || start===i.referenceTime) break;
    }
    if(!report.unknown) report.legs[0].suggested=true;
  }
  return report;
}

const localDateTime=at=>new Date(at+8*3600000).toISOString().slice(0,16);
function modeFacts(report){
  const {legs,minutes,meters,arrival,person}=report;
  return {mode:person.mode,minutes,meters,departure:localDateTime(legs[0].departure),arrival:localDateTime(arrival),
    forecast:legs.some(l=>l.forecast),reference:legs.some(l=>l.reference),
    congestion:[...new Set(legs.flatMap(l=>l.traffic.filter(p=>/拥堵|缓行/.test(p.status)).map(p=>p.status)))],
    ...transportFacts(legs[0]),
    tolls:legs.every(l=>l.tolls!=null)?legs.reduce((sum,l)=>sum+l.tolls,0):undefined};
}

function memberChoices(i,lookup,person,place,deadline){
  const routes=(person.mode?[person.mode]:modes).flatMap(mode=>{
    const p=person.mode?person:{...person,mode,automatic:true};
    const report=memberRoute(i,lookup,p,place);
    if(report.unknown)return person.mode?[report]:[];
    const [first]=report.legs;
    const alternatives=report.charging?[]:first.alternatives||[];
    delete first.alternatives;
    const options=[report,...alternatives.map(leg=>routeReport(p,[{...leg,suggested:first.suggested}]))];
    return options.map((r,n)=>({...r,choiceId:options.length===1?mode:mode+'-'+(n+1)}));
  });
  const only=person.transitOnly;
  const allowed=only?routes.filter(r=>{
    const rides=r.legs[0]?.segments?.filter(s=>s.kind!=='walk');
    return rides?.length && rides.every(s=>only==='public'?['metro','bus','ferry','rail'].includes(s.kind):s.kind===only);
  }):routes;
  const feasible=allowed.filter(r=>!r.unknown && (!i.limit || r.minutes<=i.limit) && (!deadline || r.arrival<=deadline));
  return feasible.length?feasible:allowed;
}
const choiceFacts=r=>({id:r.choiceId,...modeFacts(r)});
const memberBases=new Set(['balance','time','walk','transfers','cost','preference','traffic','effort']);
function meetingOptions(i,lookup,locations,job) {
  if(!locations.length)return [];
  const {deadline}=times(i);
  const people=i.people.map((p,index)=>({...p,place:resolve(lookup,i,'person'+index,p.origin)}));
  const activity=i.activity && resolve(lookup,i,'activity',i.activity);
  const rows=locations.map(place=>people.map(person=>memberChoices(i,lookup,person,place,deadline)));
  let choices;
  if(rows.some(row=>row.some((routes,n)=>routes.length>1 || !people[n].mode && routes.length))){
    const candidates=locations.map((place,k)=>({place:place.name,members:people.map((p,n)=>({
      name:p.name,origin:p.origin,fixed:p.mode || undefined,choices:rows[k][n].filter(r=>!r.unknown).map(choiceFacts)
    }))}));
    const params={request:job.text,history:job.history?.slice(-4),now:localDateTime(i.referenceTime),
      priority:i.priority,limit:i.limit,deadline:deadline?localDateTime(deadline):null,candidates};
    const answer=lookup('selectModes',params,'分析 Agent','按路程、出发时段和路况比较每位成员的交通方式').value;
    if(answer?.action==='ask' && answer.question)ask(String(answer.question).slice(0,300));
    choices=answer?.picks ?? answer?.modes;
    if(answer?.action!=='choose' || !Array.isArray(choices) || choices.length!==locations.length ||
      choices.some(row=>!Array.isArray(row) || row.length!==people.length)){
      blocked('Agent 未返回完整的成员交通方案，请重试。');
    }
  }
  return locations.map((place,k)=>{
    const reports=rows[k].map((routes,n)=>{
      if(!routes.length)return routeReport(people[n],[null]);
      if(people[n].mode && routes.length===1)return routes[0];
      const pick=choices[k][n];
      const chosen=routes.find(r=>r.choiceId===(typeof pick==='string'?pick:pick?.id));
      if(!chosen)blocked('Agent 选择了未核实的交通路线，请重试。');
      return {...chosen,automatic:!people[n].mode,compared:routes.map(choiceFacts),
        basis:memberBases.has(pick?.basis)?pick.basis:undefined};
    });
    const option=evaluate(place,reports,i);
    const missingTransit=people.filter((p,n)=>p.transitOnly && reports[n].unknown);
    if(missingTransit.length)option.reason=missingTransit.map(p=>p.name+'没有查到符合限制的'+
      ({metro:'地铁',bus:'公交车',public:'公共交通'})[p.transitOnly]+'方案').join('，');
    if(i.booked && !activity) return {...option,unknown:true,reason:'请补充已订活动的地点和最晚入场时刻，再核验会合后的接续'};
    if(activity && !option.unknown) {
      const start=Math.max(option.latest,deadline || 0)+(i.stay || 0)*minute;
      const walk=requestRoute(lookup,place,activity,'walk',i,start,'分析');
      if(!walk) return {...option,unknown:true,reason:'从会合入口到 '+activity.name+' 的步行接续待核实'};
      const arrival=start+walk.minutes*minute;
      const cutoff=times(i).activityDeadline;
      const slack=cutoff ? Math.floor((cutoff-arrival)/minute) : null;
      option.onward={leg:walk,arrival,slack,stay:i.stay || 0};
      if(i.booked && !cutoff) return {...option,unknown:true,reason:'到 '+activity.name+' 的步行路程已查到，请补充最晚入场时刻'};
      if(slack!=null && slack<0) option.reason=[option.reason,'到 '+activity.name+' 晚 '+(-slack)+' 分钟'].filter(Boolean).join('，');
    }
    return option;
  });
}

function chargePlan(i,lookup,origin,destination,departure,baseline) {
  const budget=i.range-i.reserve;
  const charging={budget,range:i.range,reserve:i.reserve,stations:[],stops:[]};
  const legs=[],visited=new Set();
  let start=origin,available=budget,remaining=baseline,stopMinutes=0;
  while(remaining && remaining.meters>available*1000) {
    if(legs.length>=5) {charging.issue='本轮补能查询已到上限，剩余路段待核实';break;}
    const candidates=[],checked=new Set();
    let choice;
    for (const fraction of [.8,.52]) {
      const anchor=along(remaining,available*1000/remaining.meters*fraction);
      if(!anchor) break;
      const earlier=fraction<.8;
      const stations=nearby(lookup,anchor,'充电站',9000,earlier?'拆解':'分析',
        earlier?'前一区间没有核实可接续站，提前查找充电站':'核验可用里程内的充电站')
        .filter(s=>!visited.has(s.location));
      for (const station of stations.slice(0,3)) {
        if(checked.has(station.location)) continue;
        checked.add(station.location);
        const leg=requestRoute(lookup,start,station,'car',i,departure,'分析');
        const km=leg ? leg.meters/1000 : null;
        const feasible=km!=null && km<=available && km>0;
        const info={station,km,feasible,over:km==null?null:Math.max(0,km-available),
          remaining:km!=null ? available+i.reserve-km : null,from:start.name};
        charging.stations.push(info);
        if(feasible) candidates.push({...info,leg});
      }
      const reachable=[];
      for(const c of candidates) {
        const nextDeparture=departure+(c.leg.minutes+(i.chargeMinutes||0))*minute;
        const next=requestRoute(lookup,c.station,destination,'car',i,nextDeparture,'分析');
        if(next && next.meters<remaining.meters) {
          reachable.push({...c,next,nextDeparture});
        }
      }
      if(reachable.length) {
        const criteria={from:start.name,destination:destination.name,priority:i.priority,availableKm:available,
          target:i.target,reserve:i.reserve,candidates:reachable.map((c,index)=>({index,station:c.station.name,
            address:c.station.address,km:c.km,remaining:c.remaining,minutes:c.leg.minutes,
            onwardKm:c.next.meters/1000,onwardMinutes:c.next.minutes}))};
        const result=lookup('selectCharge',criteria,'补能 Agent','比较可到达充电站及后续路程').value;
        choice=selected(result,reachable);
        break;
      }
    }
    if(!choice) {
      const over=charging.stations.filter(s=>s.from===start.name && s.over>0).sort((a,b)=>a.over-b.over)[0];
      charging.issue='从'+start.name+'出发，已查范围内缺少可达且能接续的充电站。'+
        (over?'到'+over.station.name+'超出里程预算 '+Number(over.over.toFixed(1))+' 公里。':'')+'请提前补能或调整路线。';
      break;
    }
    const stop={station:choice.station,remaining:choice.remaining,backup:null,rejectedBackups:[]};
    for(const other of candidates.filter(c=>c.station.location!==choice.station.location)) {
      const fallback=requestRoute(lookup,choice.station,other.station,'car',i,departure+choice.leg.minutes*minute,'分析');
      if(fallback && fallback.meters+choice.leg.meters<=available*1000) {
        stop.backup={name:other.station.name,extra:fallback.meters/1000};break;
      }
      if(fallback) stop.rejectedBackups.push({name:other.station.name,extra:fallback.meters/1000,
        total:(choice.leg.meters+fallback.meters)/1000,budget:available});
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
  if (!charging.issue) {
    legs.push(remaining);
    charging.remaining=available+i.reserve-remaining.meters/1000;
  }
  return {charging,legs,stopMinutes};
}

// The input order is authoritative. Arrival plus the stop duration sets the next query's time.
function orderedOption(i,lookup,departure){
  const start=resolve(lookup,i,'origin',i.origin);
  const end=resolve(lookup,i,'destination',i.destination);
  const via=i.waypoints?.length?i.waypoints.map((p,n)=>({key:waypointKey(n),stay:p.stay,place:resolve(lookup,i,waypointKey(n),p.name)})):
    i.via?[{key:'via',stay:i.stay||0,place:resolve(lookup,i,'via',i.via)}]:[];
  const stops=[{key:'origin',place:start},...via,{key:'destination',place:end,stay:0}];
  const settings={...i,direct:false,ordered:true};
  const person={name:'我',place:start,origin:i.origin};
  const {deadline}=times(i);
  function runSegment(n,mode,at){
    const from=stops[n].place,to=stops[n+1];
    const leg=requestRoute(lookup,from,to.place,mode,settings,at,'逐段算路');
    if(!leg)return null;
    return {...leg,order:n+1,toKey:to.key,stay:to.stay};
  }
  function facts(leg){
    return {...modeFacts(routeReport({...person,mode:leg.mode},[leg])),from:leg.from.name,to:leg.to.name,stay:leg.stay};
  }
  function choose(plans){
    const options=plans.map((legs,index)=>({index,mode:legs[0].mode,legs:legs.map(facts),
      minutes:legs.reduce((sum,l)=>sum+l.minutes+l.stay,0),meters:legs.reduce((sum,l)=>sum+l.meters,0)}));
    const result=lookup('selectJourney',{options,departure:options[0].legs[0].departure,deadline:deadline?localDateTime(deadline):null,
      avoid:i.avoid,request:i.request,revision:i.revision},'分析 Agent','比较实际路程、时段和交通方式').value;
    const pick=selected(result,options);
    const choice=plans[pick.index];
    for(const [offset,leg] of choice.entries())leg.compared=options.map(o=>o.legs[offset]);
    return choice;
  }
  const run=uniform=>{
    const legs=[];
    let at=departure,stopMinutes=0;
    for(let n=0;n<stops.length-1;n++){
      const requested=uniform || i.legModes[n];
      const available=(requested==='auto'?modes:[requested]).map(mode=>runSegment(n,mode,at)).filter(Boolean);
      if(!available.length){
        const missing={index:n,from:stops[n].place,to:stops[n+1].place,mode:requested};
        return {legs,missing,stopMinutes};
      }
      const leg=requested==='auto'?choose(available.map(l=>[l]))[0]:available[0];
      legs.push(leg);stopMinutes+=leg.stay;
      at+=(leg.minutes+leg.stay)*minute;
    }
    return {legs,stopMinutes};
  };
  let plan;
  if(i.mode==='auto' && !i.legModes){
    const tested=modes.map(run),complete=tested.filter(p=>!p.missing);
    plan=complete.length?{legs:choose(complete.map(p=>p.legs)),stopMinutes:complete[0].stopMinutes}:
      {legs:[],stopMinutes:0,missing:{mode:'auto'}};
  }else plan=run(i.legModes?null:i.mode);
  const {legs,missing,stopMinutes}=plan;
  const report=routeReport({...person,mode:legs[0]?.mode||i.mode},missing?[...legs,null]:legs,stopMinutes);
  if(legs.length===1 && legs[0].compared){report.automatic=true;report.compared=legs[0].compared;}
  const option=evaluate(end,[report],i);
  if(missing)option.reason=missing.from?'第 '+(missing.index+1)+' 程 '+missing.from.name+' → '+missing.to.name+' 暂无可用'+
    (missing.mode==='auto'?'':travelLabels[missing.mode])+'路线':via.length?'没有一种交通方式能走完全程，可切换多程逐段选择。':'起终点之间暂无可用路线，请检查地点或稍后重试。';
  return {...option,ordered:stops.length>2,stops,missing};
}

function singleOptions(i,lookup,departure=times(i).departure) {
  if(i.waypoints?.length || i.legModes || i.mode==='auto')return [orderedOption(i,lookup,departure)];
  const origin=resolve(lookup,i,'origin',i.origin);
  const destination=resolve(lookup,i,'destination',i.destination);
  const person={name:'我',place:origin,origin:i.origin,mode:i.mode};
  const baseline=i.roundTrip?null:requestRoute(lookup,origin,destination,i.mode,i,departure);
  if(!baseline && !i.roundTrip) return [evaluate(destination,[routeReport(person,[null])],i)];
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
      range=plan.charging.remaining;
      stopMinutes+=plan.stopMinutes;
    } else legs.push(direct);
    if (end===via) {
      start=end;
      stopMinutes+=i.stay ?? 0;
      depart=departure+(legs.reduce((sum,l)=>sum+l.minutes,0)+stopMinutes)*minute;
    }
  }
  const report=routeReport(person,charging?.issue ? [...legs,null] : legs,stopMinutes);
  const option=evaluate(destination,[report],i);
  if (charging) {
    if(!report.unknown) charging.remaining=range;
    option.charging=charging;
  }
  if(via && baseline && !report.unknown) option.detour={minutes:report.minutes-stopMinutes-baseline.minutes,meters:report.meters-baseline.meters};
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
  const interests=i.interests;
  for(const tag of interests) {
    const anchors=i.along ? reports.flatMap((r,index)=>r.legs.map(leg=>({center:along(leg,.5),index}))) : [{center:option.place.location}];
    for(const {center,index} of anchors.slice(0,6)) {
      if(!center) continue;
      const pois=nearby(lookup,center,tag,1500);
      for(const p of pois.slice(0,3)) facilities.push({...p,tag,index});
    }
  }
  return {facilities:unique(facilities),alerts:[...new Set(alerts)]};
}

function missing(i) {
  if(i.nearby)return i.origin?null:'没有可用定位。请告诉我想在哪个地点附近查找，或先在地图选点。';
  const target=i.discovery?.target;
  if(!i.meeting && !modes.includes(i.mode) && i.mode!=='auto' && !i.legModes) return '你希望使用哪种交通方式？';
  if(!i.meeting && i.waypoints?.length && (i.ev || i.via || target==='via'))return '请先确认途经点顺序，分段行程暂不支持自动补能或额外绕行。';
  if(i.meeting && target==='via') return '请先确认会合点，再调整后续行程。';
  if(i.roundTrip && !i.via && !i.waypoints?.length && target!=='via') return '往返途中希望在哪一站停留？';
  if((i.via || target==='via') && i.stay==null) return '途经地点计划停留多少分钟？';
  if(!i.destination && target!=='destination') return i.meeting?'请补充会合地点或想找的场所。':'请补充目的地。';
  if(i.meeting) {
    if(i.people.length<2 || i.people.some(p=>!p.origin)) return '请补全至少两个人的出发地。';
    if(i.ev && !i.people.some(p=>memberVehicle(i,p).ev)) return '请告诉我哪位成员驾驶纯电车。';
    for(const person of i.people) {
      const v=memberVehicle(i,person);
      if(v.ev && (!v.range || v.reserve==null || v.range<=v.reserve)) return '请补充'+person.name+'的仪表续航和保留公里数，剩余续航需高于保留值。';
    }
  } else if(!i.origin) return '请补充出发地和目的地，或在出行条件中填写。';
  if(!i.meeting && i.ev && (!i.range || i.reserve==null || i.range<=i.reserve)) return '请填写仪表剩余续航和希望保留的公里数，剩余续航需高于保留值。';
  if(i.date && !i.time && !(i.meeting && (i.date===chinaDate(i.referenceTime) || i.deadline || i.people.every(p=>p.time)))) return '请补充这一天的出发时刻。';
  if(i.meeting && i.activityDeadline && !i.activity) return '请补充会合后要前往的活动地点，以便核对入场时间。';
}

// Resolve only the lines that will actually be drawn, after all decisions.
// The lookup is cosmetic. It must not invalidate an otherwise usable plan.
function addLineColors(lookup,options){
  const legs=options.flatMap(o=>o.reports.flatMap(r=>r.legs)).filter(l=>l.segments?.length);
  const ids=[...new Set(legs.flatMap(l=>l.segments.map(s=>s.lineId)).filter(Boolean))].sort();
  const colors={};
  for(let n=0;n<ids.length;n+=10){
    const result=lookup('lineColors',{id:ids.slice(n,n+10).join('|'),extensions:'all'},'地图','获取高德地铁线路颜色',true);
    Object.assign(colors,result.value);
  }
  for(const leg of legs)leg.segments=leg.segments.map(s=>colors[s.lineId]?{...s,color:colors[s.lineId]}:s);
}

// Replay a deterministic planning turn from persisted tool observations.
// Yield at the first missing dependency. The worker owns all network and writes.
export function planMission(job) {
  if((!job.direct || job.intent.mode==='auto' || job.intent.legModes?.includes('auto')) && !modelEnabled()) return {status:'blocked',message:'规划 Agent 尚未配置。可手动指定交通方式后重试。'};
  const errors=new Set();
  let expires=Infinity;
  function lookup(tool,params,role,label,optional=false) {
    const key=tool+':'+JSON.stringify(params);
    let record=job.evidence[key];
    const ttl=({car:2,bus:10,ride:15,walk:15,forecast:10,search:30,around:30})[tool] || 1440;
    if(tool==='forecast' && (!record || record.at+ttl*minute<=Date.now())) {
      const denial=Object.entries(job.evidence).find(([k,r])=>k.startsWith('forecast:') && r.code==='10012' && r.at+ttl*minute>Date.now());
      if(denial) record=denial[1];
    }
    if(!record || record.at+ttl*minute<=Date.now()) {
      if(tool==='lineColors' && !job.budget)return {value:null};
      if(tool!=='lineColors' && optional && job.budget<=(job.intent.meeting?2:0)) {
        const error='本轮查询预算已用完，'+label+' 待核实';
        errors.add(error);
        return {value:null,error};
      }
      throw {message:role+' · '+label,step:{key,tool,params,role,label,optional}};
    }
    if(record.error && tool!=='lineColors') errors.add(record.error);
    if(!agentTools.has(tool) && tool!=='lineColors') expires=Math.min(expires,record.at+ttl*minute);
    return record;
  }
  try {
    infer(job,lookup);
    const intent={...job.intent,direct:job.direct,referenceTime:job.revisionAt ?? job.created};
    if(intent.mode==='auto' || intent.legModes?.includes('auto')){
      intent.request=job.history?.findLast(m=>m.role==='user')?.text || job.text;
      intent.revision=job.rev;
    }
    const question=missing(intent);
    if(question) return {status:'question',message:question};
    if(intent.nearby)return searchPlaces(job,intent,lookup);
    const decision=job.direct?directRoutes(intent,lookup):decideRoute(job,intent,lookup);
    if(decision.status) return decision;
    const {options,best,active:i,recommendation,valid,reason}=decision;
    const {report,compare}=decision;
    addLineColors(lookup,options.concat(compare.map(c=>c.option)));
    const draft={options,recommendation,verified:!!valid.length&&!job.direct,...report,compare,expires:Number.isFinite(expires)?expires:Date.now()+2*minute,errors:[...errors]};
    if(i.meeting){
      draft.screening=decision.screening;
      if(valid.length)draft.basis=decision.basis;
    }
    // Ordinals keep their original meaning across route revisions, until the next place search.
    job.context={places:job.context?.places,options:observations(options),selected:valid.length?recommendation:null,
      facilities:report.facilities.map(({name,address,tag})=>({name,address,tag}))};
    const status=valid.length ? 'ready' : options.some(o=>o.unknown) ? 'partial' : 'conflict';
    let message=best.charging?.issue || best.reason || '已核算各段路程和到达时间';
    if(i.meeting && valid.length) {
      message='推荐 '+best.place.name+'，最长 '+best.longest+' 分钟，耗时差 '+best.spread+' 分钟';
      if(valid.length>1) {
        const other=valid.find(o=>o!==best),delta=best.total-other.total;
        const saving=best.reports.map((r,n)=>({name:r.person.name,minutes:other.reports[n].minutes-r.minutes})).sort((a,b)=>b.minutes-a.minutes)[0];
        message+='。相比 '+other.place.name+'，'+(saving.minutes>0?saving.name+' 少走 '+saving.minutes+' 分钟，':'')+
          (delta?'全组合计'+(delta>0?'多花 ':'节省 ')+Math.abs(delta)+' 分钟':'全组合计耗时相同')+'。';
      }
    }
    if(status==='ready' && i.roundTrip) {
      const r=best.reports[0],last=r.legs.at(-1);
      message='经 '+r.legs[0].to.name+'，'+drivingTime(r.arrival)+' 返回 '+best.place.name+
        '。在途 '+(r.minutes-r.stopMinutes)+' 分钟，停留 '+r.stopMinutes+' 分钟，共 '+r.minutes+' 分钟';
      if(best.slack!=null) message+='。最晚 '+drivingTime(times(i).deadline-last.minutes*minute)+' 折返，预计余量 '+best.slack+' 分钟';
    } else if(reason && !i.meeting) message=reason+' · '+message;
    return {status,message,draft};
  } catch(result) {
    if(result.step || result.status) return result;
    throw result;
  }
}
