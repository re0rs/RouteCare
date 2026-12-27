import {applyFields,chinaDate,discoverySpec,modes,times} from './intent.mjs';
import {interpretTurn,modelContext} from './conversation.mjs';
import {along,midpoint,requestRoute,drivingTime} from './directions.mjs';
import {distance} from './web/model.js';
import {agentTools,modelEnabled} from './model-client.mjs';
import {waypointKey} from './web/itinerary.js';
import {buildJourneys,journeyMetrics,journeyObjective} from './journey.mjs';
import {assessMeetings,coverAreas,dominates,feasibleGroup,improvesRoute,meetingCenters,mergePool,placeKey,routeIssue,validMeeting} from './meeting-evaluation.mjs';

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
    const route=i.mode==='auto'?orderedOptions({...i,via:'',waypoints:[],legModes:null,direct:true},lookup,times(i).departure)[0].reports[0].legs[0]:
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
  if(!pool.length)return {eligible:[],pinned:[]};
  const places=pool.map(({place:{name,type,address,tag,hours},sources},index)=>({
    index,name,type,address,tag,hours,areas:[...sources]
  }));
  const params={request:job.text,history:job.history?.slice(-4),priority:i.priority,keywords:spec.keywords,include:i.includePlaces,places};
  const reply=lookup('screenPlaces',params,'规划 Agent','按活动要求核对候选地点和服务类型').value;
  if(reply?.action==='ask' && reply.question)ask(String(reply.question).slice(0,300));
  const indices=reply?.indices;
  if(reply?.action!=='choose' || !Array.isArray(indices) || new Set(indices).size!==indices.length ||
    indices.some(index=>!Number.isInteger(index)||!pool[index]))blocked('Agent 返回的地点筛选结果无效，请重试。');
  const pinned=[];
  for(const [n,name] of (i.includePlaces||[]).entries()){
    const index=reply.includeIndices?.[n];
    if(!indices.includes(index)||!pool[index].sources.has('include:'+name))
      ask('没有核实到适合本次活动的“'+name+'”，请确认地点名称或区域。');
    if(!pinned.includes(pool[index].place))pinned.push(pool[index].place);
  }
  return {eligible:indices.map(index=>pool[index]),pinned};
}

function findMeetingPlaces(job,i,lookup,spec,state){
  const {pool,centers,queries,selected}=state;
  const origins=i.people.map((p,n)=>resolve(lookup,i,'person'+n,p.origin));
  const areas=spec.anchor==='center'?meetingCenters(origins,spec.fixedArea?1:Math.floor(6/spec.keywords.length)):[];
  for(const center of areas){
    if(!centers.has(center))centers.set(center,centers.size);
    for(const keyword of spec.keywords){
      queries.add(JSON.stringify([center,keyword,spec.radius]));
      const rows=nearby(lookup,center,keyword,spec.radius,'规划 Agent',
        '会合区域 '+(centers.get(center)+1)+' · 查找'+keyword,true);
      mergePool(pool,rows,centers.get(center));
    }
  }
  if(!areas.length){
    const rows=discover(i,lookup,spec);
    mergePool(pool,rows,'anchor');
    queries.add(JSON.stringify(spec));
  }
  for(const name of i.includePlaces||[]){
    const params={keywords:name,page_size:'5',show_fields:'navi,business'};
    if(i.city)params.region=i.city;
    const rows=lookup('search',params,'规划 Agent','核对指定的对比地点 · '+name).value;
    mergePool(pool,rows,'include:'+name);
    queries.add('include:'+name);
  }
  if(!pool.size && i.includePlaces?.length)ask('没有核实到指定的对比地点，请确认名称或区域。');
  const {eligible,pinned}=screenPlaces(job,i,lookup,spec,[...pool.values()]);
  const capacity=meetingCapacity(i,queries.size);
  if(pinned.length>capacity)ask('本轮最多可完整核算 '+capacity+' 处，请缩小指定地点范围或明确出行方式。');
  const places=coverAreas(eligible,capacity,[...new Set([...pinned,...selected])]);
  state.selected=places;
  const keys=new Set(places.map(placeKey));
  const accepted=new Set(eligible.map(e=>placeKey(e.place)));
  const audit=[...pool.values()].map(e=>({name:e.place.name,sources:[...e.sources],
    status:keys.has(placeKey(e.place))?'compared':accepted.has(placeKey(e.place))?'budget':'screened'}));
  const covered=new Set(audit.filter(p=>p.status==='compared').flatMap(p=>p.sources));
  return {places,screening:{found:pool.size,compared:places.length,centers:centers.size,
    uncovered:[...centers.values()].filter(x=>!covered.has(x)).length,audit,capacity}};
}

function transportFacts(l){
  return {transitLabel:l.transitLabel,transfers:l.transfers,walkingMeters:l.walkingMeters,transferCount:l.transferCount,
    fare:l.fare,tolls:l.tolls};
}
function observations(options) {
  return options.map((o,index)=>({
    index,infeasible:!!(o.unknown || o.reason),issue:o.charging?.issue || o.reason,
    place:o.candidate?.name || o.place.name,address:(o.candidate||o.place).address,
    totalMinutes:o.total,longest:o.longest,wait:o.wait,spread:o.spread,slack:o.slack,journey:journeyFacts(o.journey),
    fairness:o.fairness,variant:o.variant,placeIndex:o.placeIndex,dominatedBy:o.dominatedBy,
    activitySlack:o.onward?.slack,remainingKm:o.charging?.remaining,
    routes:o.reports.map(r=>({person:r.person.name,mode:r.person.mode,departure:r.legs[0] && drivingTime(r.legs[0].departure),minutes:r.minutes,meters:r.meters,
      arrival:r.arrival?drivingTime(r.arrival):null,stopMinutes:r.stopMinutes,basis:r.basis,choiceId:r.choiceId,
      legs:r.legs.map(l=>({from:l.from.name,to:l.to.name,mode:l.mode,minutes:l.minutes,stay:l.stay,strategies:l.strategies,
        departure:localDateTime(l.departure),reference:l.reference,forecast:l.forecast,...transportFacts(l),
        congestion:[...new Set(l.traffic.filter(p=>p.status==='拥堵'||p.status==='严重拥堵').map(p=>p.road))].slice(0,5)}))
    }))
  }));
}

function missingMeetingDate(i){
  if(!i.meeting || i.date)return '';
  const clock=i.people.flatMap(p=>[p.time||i.time,p.earliest,p.deadline,p.returnTime]).filter(Boolean);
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
        next.people.some(p=>[p.time||next.time,p.earliest,p.deadline,p.returnTime].some(t=>t&&t<drivingTime(at)))){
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
  const options=singleOptions(i,lookup);
  const [best]=options;
  const report=best.reports[0];
  const first=report.legs[0];
  if(first && !i.via && !i.roundTrip && !best.journey && i.mode!=='auto'){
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
  const search={pool:new Map(),centers:new Map(),queries:new Set(),selected:[]};
  for(let pass=0;pass<2;pass++) {
    let options=[],screening;
    if(i.meeting){
      const found=spec?findMeetingPlaces(job,i,lookup,spec,search):{places:[resolve(lookup,i,'destination',i.destination)]};
      screening=found.screening;
      options=meetingOptions(i,lookup,found.places,job);
      if(spec)for(const o of options)Object.assign(o,{candidate:o.place,candidateKey:spec.target});
    }else if(spec) {
      options=discover(i,lookup,spec).flatMap(place=>{
        const journeys=singleOptions(applyFields(i,{point:{...place,key:spec.target}}),lookup);
        return journeys.map(option=>({...option,candidate:place,candidateKey:spec.target}));
      });
    } else options=singleOptions(i,lookup);
    const evaluation=i.meeting?assessMeetings(options,i.weight):undefined;
    if(evaluation)for(const o of options){
      const better=options.findIndex(a=>dominates(a,o,i.meetingGoal));
      if(better>=0)o.dominatedBy=better;
    }
    // Only an explicit minimization goal restricts the eligible set. For a
    // balanced or personal request, the Agent weighs the measured tradeoffs.
    const leaders=evaluation?.leaders[i.meetingGoal];
    const objective=i.meeting?(leaders && {goal:i.meetingGoal,indices:leaders.filter(n=>options[n].dominatedBy==null)}):
      journeyObjective(options,i.journey);

    const details=options.map(option=>{
      const active=option.candidate?applyFields(i,{point:{...option.candidate,key:option.candidateKey}}):i;
      const report=option.unknown || option.reason?{facilities:[],alerts:[]}:analyzeRoute(active,option,lookup);
      return {report,compare:compareTimes(active,option,lookup)};
    });
    const {locations,...conditions}=i;
    const facts=observations(options);
    const params={request:job.text,history:job.history?.slice(-6),conditions,discovery:spec,
      details:details.map(({report,compare})=>({alerts:report.alerts,
        facilities:report.facilities.slice(0,10).map(({name,tag})=>({name,tag})),
        compare:compare.map(c=>({time:drivingTime(c.at),minutes:c.minutes,travelDelta:c.travelDelta,arrivalDelta:c.arrivalDelta,slack:c.option.slack,forecast:c.forecast}))})),
      canSearch:!!spec && !spec.fixedArea && pass===0 && (!screening||screening.compared<screening.capacity),
      evaluation,objective,options:facts.filter((o,n)=>!i.meeting||o.placeIndex===n),
      routeVariants:i.meeting?facts.filter((o,n)=>o.placeIndex!==n):undefined,revision:job.rev};
    let result=lookup('analyze',params,'分析 Agent','根据实测路线核对约束与候选').value;
    const rejected=answer=>{
      const chosen=options[answer?.index];
      return answer?.action!=='choose'||!Number.isInteger(answer.index)||!chosen||!validMeeting(chosen)||chosen.dominatedBy!=null||
        objective&&!objective.indices.includes(answer.index);
    };
    let unverified=false;
    if((i.meeting||objective) && result?.action==='choose' && options.some(validMeeting) && rejected(result)){
      const validation=objective?'用户本次明确要求最小化 '+objective.goal+'，只能从这些原始 index 中重选：'+objective.indices.join('、'):
        '请在 options 和 routeVariants 中重选可行且未被全面超过的方案，使用原 index。';
      result=lookup('analyze',{...params,canSearch:false,validation},'分析 Agent','复核方案是否符合最新偏好和限制').value;
      unverified=rejected(result);
    }
    if(!unverified && result?.action==='search') {
      if(!params.canSearch || spec.target!==result.discovery?.target) ask('候选检索无法继续，请指定一个地点或调整范围。');
      try {spec=discoverySpec(result.discovery);} catch {blocked('Agent 补查条件无效。');}
      continue;
    }
    if(!options.length) {
      if(result?.action==='ask') selected(result,options);
      return {status:'partial',message:'在当前搜索范围未找到可用地点，请调整条件。'};
    }
    let valid=options.filter(validMeeting);
    // The first visible row is a preview only if the Agent failed validation twice.
    const best=unverified?valid.find(o=>o.dominatedBy==null):valid.length?selected(result,options):options[0];
    if(valid.length && !valid.includes(best)) blocked('Agent 选择了未通过硬条件校验的路线，已停止推荐。');
    if(best.dominatedBy!=null)blocked('所选会合方案让成员多赶路且没有可核实的收益，请重新规划。');
    const chosenDetails=details[options.indexOf(best)];
    if(i.meeting){
      const visible=options.filter((o,n)=>o.placeIndex===n);
      for(const o of options){
        if(o===best || visible[o.placeIndex].dominatedBy!=null && o.dominatedBy==null)visible[o.placeIndex]=o;
      }
      if(evaluation){
        evaluation.plans=options.map((o,n)=>({index:n,placeIndex:o.placeIndex,variant:o.variant,
          choices:o.reports.map(r=>r.choiceId),minutes:o.reports.map(r=>r.minutes),fairness:o.fairness,
          issue:o.reason,dominatedBy:o.dominatedBy,chosen:!unverified&&o===best&&valid.length>0}));
      }
      options=visible;
      valid=options.filter(validMeeting);
      if(valid.length>1){
        const ranked=valid.toSorted((a,b)=>a.fairness.score-b.fairness.score||a.total-b.total);
        for(const o of valid){
          const peer=o===best||unverified?ranked.find(x=>x!==o):best;
          o.compareWith=options.indexOf(peer);
        }
      }
    }
    const recommendation=options.indexOf(best);
    const active=best.candidate?applyFields(i,{point:{...best.candidate,key:best.candidateKey}}):i;
    const reason=valid.length&&!unverified?explain(best,result.basis):'';
    const basis=objective?(objective.goal==='total'?'totalMinutes':objective.goal):result?.basis;
    return {options,best,active,recommendation,reason,valid,basis,screening,evaluation,unverified,...chosenDetails};
  }
}

function unique(rows) {
  return [...new Map(rows.map(p=>[p.id || p.location,p])).values()];
}
function nearby(lookup,location,keywords,radius,role='分析',label='查找附近的'+keywords,business=false) {
  const result=lookup('around',{location,keywords,radius:String(radius),page_size:'12',show_fields:business?'navi,business':'navi'},
    role,label,true);
  return business?[...new Map((result.value||[]).map(p=>[placeKey(p),p])).values()]:unique(result.value || []);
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
  let unknown=false;
  if(i.limit && longest>i.limit) issues.push('超过个人上限 '+(longest-i.limit)+' 分钟');
  if(deadline && latest>deadline) issues.push('预计迟到 '+Math.ceil((latest-deadline)/minute)+' 分钟');
  const wait=Math.ceil((latest-Math.min(...arrivals))/minute),spread=longest-Math.min(...costs);
  if(i.meeting){
    if(i.maxWait!=null && wait>i.maxWait)issues.push('等待超过 '+i.maxWait+' 分钟');
    if(i.maxSpread!=null && spread>i.maxSpread)issues.push('耗时差超过 '+i.maxSpread+' 分钟');
    for(const r of reports){
      const problem=individualIssue(i,r.person,r);
      if(problem){
        if(problem.unknown)unknown=true;
        issues.push(problem.message);
      }
    }
  }
  return {place,reports,longest,latest,total:costs.reduce((a,b)=>a+b,0),slack:deadline?Math.floor((deadline-latest)/minute):null,
    spread,wait,reason:issues.join('，'),...(unknown?{unknown:true}:{})};
}
const atTime=(i,time)=>times({...i,time}).departure;
function individualIssue(i,p,r){
  if(p.accessible)return {unknown:true,message:p.name+'的无障碍通行条件待核实'};
  if(p.earliest && r.legs[0].departure<atTime(i,p.earliest))return {message:p.name+'最早 '+p.earliest+' 才能出发'};
  if(p.deadline && r.arrival>atTime(i,p.deadline))return {message:p.name+'无法在 '+p.deadline+' 前到达'};
  return routeIssue(p,r);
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
function meetingCapacity(i,searches) {
  const perPlace=i.people.reduce((sum,p)=>{
    const allowed=p.mode?[p.mode]:p.allowedModes||modes;
    const forecast=(i.time||p.time||p.earliest)&&allowed.includes('car')?1:0;
    const adjust=!i.time&&!p.time&&(i.deadline||i.departurePolicy==='flexible')?2:0;
    return sum+allowed.length+forecast+adjust+(p.returnTime?1:0);
  },i.activity?1:0);
  const available=queryBudget-i.people.length-searches-6;
  return Math.min(6,Math.max(1,Math.floor(available/perPlace)));
}

function memberRoute(i,lookup,person,place,proposed) {
  const {deadline,departure}=times(i);
  const explicit=person.time || i.time;
  const earliest=person.earliest?atTime(i,person.earliest):i.referenceTime;
  let start=proposed ?? (explicit?atTime(i,explicit):Math.max(earliest,departure));
  const vehicle=person.automatic?{...i,ev:false}:memberVehicle(i,person);
  function travel(at,role) {
    const leg=requestRoute(lookup,person.place,place,person.mode,vehicle,at,role);
    if(!leg || !vehicle.ev) return routeReport(person,[leg]);
    const plan=chargePlan(vehicle,lookup,person.place,place,at,leg);
    const report=routeReport(person,plan.charging.issue ? [...plan.legs,null] : plan.legs,plan.stopMinutes);
    return {...report,charging:plan.charging};
  }
  let report=travel(start,'拆解');
  if(!report.unknown && !explicit && deadline && proposed==null && i.departurePolicy!=='fixed') {
    for(let check=0;check<3;check++) {
      start=Math.max(earliest,i.referenceTime,deadline-report.minutes*minute);
      report=travel(start,'分析');
      if(report.unknown || report.arrival<=deadline || start===Math.max(earliest,i.referenceTime)) break;
    }
    if(!report.unknown) report.legs[0].suggested=true;
  }
  return report;
}

const localDateTime=at=>new Date(at+8*3600000).toISOString().slice(0,16);
function modeFacts(report){
  const {legs,minutes,meters,arrival,person}=report;
  return {mode:person.mode,minutes,meters,departure:localDateTime(legs[0].departure),arrival:localDateTime(arrival),
    forecast:legs.some(l=>l.forecast),reference:legs.some(l=>l.reference),strategies:legs[0].strategies,
    congestion:[...new Set(legs.flatMap(l=>l.traffic.filter(p=>/拥堵|缓行/.test(p.status)).map(p=>p.status)))],
    ...transportFacts(legs[0]),
    tolls:legs.every(l=>l.tolls!=null)?legs.reduce((sum,l)=>sum+l.tolls,0):undefined};
}

function memberChoices(i,lookup,person,place,deadline,proposed){
  const routes=(person.mode?[person.mode]:person.allowedModes||modes).flatMap(mode=>{
    const p=person.mode?person:{...person,mode,automatic:true};
    const report=memberRoute(i,lookup,p,place,proposed);
    if(report.unknown)return person.mode?[report]:[];
    const [first]=report.legs;
    const alternatives=report.charging?[]:first.alternatives||[];
    delete first.alternatives;
    const options=[report,...alternatives.map(leg=>routeReport(p,[{...leg,suggested:first.suggested}]))];
    return options.map((r,n)=>({...r,choiceId:options.length===1?mode:mode+'-'+(n+1)}));
  });
  const allowed=routes.filter(r=>matchesTransit(person,r.legs[0]));
  const feasible=allowed.filter(r=>!r.unknown && !individualIssue(i,person,r) && (!i.limit || r.minutes<=i.limit) && (!deadline || r.arrival<=deadline));
  return feasible.length?feasible:allowed;
}
const choiceFacts=r=>({id:r.choiceId,...modeFacts(r)});
const memberBases=new Set(['balance','time','walk','transfers','cost','preference','traffic','effort']);
function selectedReport(r,p,routes,basis){
  if(!r)return routeReport(p,[null]);
  if(r.unknown || p.mode && routes.length===1)return r;
  return {...r,automatic:!p.mode,compared:routes.filter(x=>!x.unknown).map(choiceFacts),
    basis:memberBases.has(basis)?basis:undefined};
}

// A proposed departure is never displayed as verified until we have actually
// looked up that time. Keep a fixed participant's original departure intact.
function stagger(i,lookup,place,reports){
  if(i.departurePolicy!=='flexible'||i.time||i.deadline||reports.some(r=>r.unknown))return reports;
  const target=Math.max(...reports.map(r=>r.arrival));
  return reports.map(r=>{
    const p=r.person;
    if(p.time || r.arrival===target || r.charging)return r;
    const at=target-r.minutes*minute;
    const routes=memberChoices(i,lookup,p,place,null,at).filter(x=>!x.unknown && !individualIssue(i,p,x) && (!i.limit||x.minutes<=i.limit));
    const exact=routes.find(x=>JSON.stringify(x.legs[0].transfers)===JSON.stringify(r.legs[0].transfers));
    if(!exact || exact.arrival>target || exact.arrival<=r.arrival)return r;
    exact.legs[0].suggested=true;
    return {...selectedReport(exact,p,routes,r.basis),automatic:r.automatic,originalDeparture:r.legs[0].departure};
  });
}

function checkReturn(i,lookup,option){
  if(option.unknown)return;
  const issues=[];
  for(const r of option.reports){
    const p=r.person;
    if(!p.returnTime)continue;
    const start=option.onward?.leg.to||option.place;
    const at=atTime(i,p.returnTime);
    if(at<(option.onward?.arrival??option.latest+(i.stay||0)*minute)){
      issues.push(p.name+'的返程早于活动结束');continue;
    }
    const leg=requestRoute(lookup,start,p.place,p.mode,i,at,'返程核验');
    const allowed=leg?[leg,...leg.alternatives||[]].find(l=>{
      if(!matchesTransit(p,l))return false;
      return !routeIssue(p,routeReport(p,[l]));
    }):null;
    if(!allowed || p.ev){
      option.unknown=true;
      issues.push(p.name+' '+p.returnTime+' 的返程待核实');
    }else{
      option.returns??=[];
      option.returns.push({name:p.name,time:p.returnTime,minutes:allowed.minutes,mode:p.mode,
        transitLabel:allowed.transitLabel,transfers:allowed.transfers,reference:allowed.reference});
    }
  }
  if(issues.length)option.reason=[option.reason,...issues].filter(Boolean).join('，');
}

function matchesTransit(person,leg){
  if(!person.transitOnly||leg&&leg.mode!=='bus')return true;
  const rides=leg?.segments?.filter(s=>s.kind!=='walk');
  return rides?.length && rides.every(s=>person.transitOnly==='public'?['metro','bus','ferry','rail'].includes(s.kind):s.kind===person.transitOnly);
}
function meetingOptions(i,lookup,locations,job) {
  if(!locations.length)return [];
  const {deadline}=times(i);
  const people=i.people.map((p,index)=>({...p,place:resolve(lookup,i,'person'+index,p.origin)}));
  const activity=i.activity && resolve(lookup,i,'activity',i.activity);
  const rows=locations.map(place=>people.map(person=>{
    const routes=memberChoices(i,lookup,person,place,deadline);
    return routes.filter(r=>r.unknown || !routes.some(other=>!other.unknown && improvesRoute(other,r)));
  }));
  let choices;
  if(rows.some(row=>row.some((routes,n)=>routes.length>1 || !people[n].mode && routes.length))){
    const candidates=locations.map((place,k)=>({place:place.name,members:people.map((p,n)=>({
      name:p.name,origin:p.origin,fixed:p.mode || undefined,choices:rows[k][n].filter(r=>!r.unknown).map(choiceFacts)
    }))}));
    const params={request:job.text,history:job.history?.slice(-4),now:localDateTime(i.referenceTime),
      priority:i.priority,goal:i.meetingGoal,limit:i.limit,departurePolicy:i.departurePolicy,
      maxWait:i.maxWait,maxSpread:i.maxSpread,deadline:deadline?localDateTime(deadline):null,candidates};
    const answer=lookup('selectModes',params,'分析 Agent','按路程、出发时段和路况比较每位成员的交通方式').value;
    if(answer?.action==='ask' && answer.question)ask(String(answer.question).slice(0,300));
    choices=answer?.picks ?? answer?.modes;
    if(answer?.action!=='choose' || !Array.isArray(choices) || choices.length!==locations.length ||
      choices.some(row=>!Array.isArray(row) || row.length!==people.length)){
      blocked('Agent 未返回完整的成员交通方案，请重试。');
    }
  }
  function build(place,reports,k,variant){
    const option=evaluate(place,stagger(i,lookup,place,reports),i);
    option.placeIndex=k;option.variant=variant;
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
    checkReturn(i,lookup,option);
    return option;
  }
  const variants=[];
  const primary=locations.map((place,k)=>{
    const reports=rows[k].map((routes,n)=>{
      if(!routes.length)return routeReport(people[n],[null]);
      if(people[n].mode && routes.length===1)return routes[0];
      const pick=choices[k][n];
      const chosen=routes.find(r=>r.choiceId===(typeof pick==='string'?pick:pick?.id));
      if(!chosen)blocked('Agent 选择了未核实的交通路线，请重试。');
      return selectedReport(chosen,people[n],routes,pick?.basis);
    });
    const option=build(place,reports,k,'agent');
    const lists=rows[k].map(routes=>routes.filter(r=>!r.unknown).toSorted((a,b)=>a.minutes-b.minutes));
    const fast=feasibleGroup(lists,i);
    if(fast && fast.some((r,n)=>r.choiceId!==reports[n].choiceId)){
      const alternative=build(place,fast.map((r,n)=>selectedReport(r,people[n],rows[k][n],'time')),k,'efficient');
      if(!validMeeting(option) && validMeeting(alternative))return alternative;
      if(validMeeting(alternative))variants.push(alternative);
    }
    return option;
  });
  return [...primary,...variants];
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
function journeyFacts(j){
  if(!j)return;
  const {features,...rest}=j;
  return {...rest,walkTypes:features.map(f=>f.type)};
}
function orderedOptions(i,lookup,departure){
  const start=resolve(lookup,i,'origin',i.origin);
  const end=resolve(lookup,i,'destination',i.destination);
  const via=i.waypoints?.length?i.waypoints.map((p,n)=>({key:waypointKey(n),stay:p.stay,rest:p.rest,place:resolve(lookup,i,waypointKey(n),p.name)})):
    i.via?[{key:'via',stay:i.stay||0,place:resolve(lookup,i,'via',i.via)}]:[];
  const stops=[{key:'origin',place:start},...via,{key:'destination',place:end,stay:0}];
  const {rows,weather,truncated}=buildJourneys(i,stops,lookup,departure,queryBudget);
  const person={name:'我',place:start,origin:i.origin};
  const automatic=i.legModes?i.legModes.includes('auto'):i.mode==='auto';
  const options=rows.map(({legs,missing,reason,unknown,metrics,visited})=>{
    const incomplete=legs.length!==stops.length-1;
    const report=routeReport({...person,mode:legs[0]?.mode||i.mode},incomplete?[...legs,null]:legs,
      legs.reduce((sum,l)=>sum+l.stay,0));
    const option=evaluate(end,[report],i);
    if(reason)option.reason=reason;
    if(unknown)option.unknown=true;
    const orderedStops=[...visited,...stops.filter(s=>!visited.includes(s))];
    const journey={...(metrics||journeyMetrics(legs,i.journey)),weather,truncated,automatic,
      reordered:orderedStops.some((s,n)=>s!==stops[n])};
    return {...option,ordered:stops.length>2,stops:orderedStops,missing,journey};
  });
  if(i.direct&&(automatic||i.journey)&&options.some(o=>!o.reason&&!o.unknown)){
    const facts=options.map((o,index)=>{
      const report=o.reports[0];
      return {index,mode:report.person.mode,minutes:report.minutes,meters:report.meters,journey:journeyFacts(o.journey),
        legs:report.legs.map(l=>({...modeFacts(routeReport({...person,mode:l.mode},[l])),
          from:l.from.name,to:l.to.name,stay:l.stay}))};
    });
    const {deadline}=times(i);
    const objective=journeyObjective(options,i.journey);
    const params={options:facts,departure:localDateTime(departure),objective,
      deadline:deadline?localDateTime(deadline):null,preferences:i.journey,avoid:i.avoid,request:i.request,revision:i.revision};
    let result=lookup('selectJourney',params,'分析 Agent','比较整趟用时、连续步行和换乘接续').value;
    if(objective&&result?.action==='choose'&&!objective.indices.includes(result.index)){
      result=lookup('selectJourney',{...params,validation:'按最新目标重选，只能使用 objective.indices 中的原始编号'},
        '分析 Agent','复核最新出行偏好').value;
      if(!objective.indices.includes(result?.index))blocked('尚未选出符合最新出行偏好的路线，请重试。');
    }
    const pick=selected(result,options);
    return [pick,...options.filter(o=>o!==pick)];
  }
  return options;
}

function singleOptions(i,lookup,departure=times(i).departure) {
  const detailed=i.journey||(!i.via&&!i.roundTrip&&['walk','bus'].includes(i.mode));
  if(i.waypoints?.length || i.legModes || i.mode==='auto' || detailed&&!i.ev)return orderedOptions(i,lookup,departure);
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
  if(i.journey && (i.meeting||i.ev))return '个人路线偏好暂时不能与会合或自动补能同时核验。请保留一种规划方式，或明确取消个人路线偏好。';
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
  if(i.date && !i.time && !(i.meeting && (i.date===chinaDate(i.referenceTime) || i.deadline && i.departurePolicy!=='fixed' || i.people.every(p=>p.time||p.earliest)))) return '请补充这一天的出发时刻。';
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
  const needsAgent=!job.direct || job.intent.mode==='auto' || job.intent.legModes?.includes('auto') || !!job.intent.journey;
  if(needsAgent && !modelEnabled()) return {status:'blocked',message:'规划 Agent 尚未配置。可手动指定交通方式后重试。'};
  const errors=new Set();
  let expires=Infinity;
  function lookup(tool,params,role,label,optional=false) {
    const key=tool+':'+JSON.stringify(params);
    let record=job.evidence[key];
    const ttl=({car:2,bus:10,ride:15,walk:15,forecast:10,search:30,around:30,weather:30})[tool] || 1440;
    if(tool==='forecast' && (!record || record.at+ttl*minute<=Date.now())) {
      const denial=Object.entries(job.evidence).find(([k,r])=>k.startsWith('forecast:') && r.code==='10012' && r.at+ttl*minute>Date.now());
      if(denial) record=denial[1];
    }
    if(!record || record.at+ttl*minute<=Date.now()) {
      if(tool==='lineColors' && !job.budget)return {value:null};
      if(tool!=='lineColors' && optional && job.budget<=(job.intent.meeting?2:needsAgent?1:0)) {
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
    if(intent.meeting){
      const weight=Number(process.env.ROUTECARE_MEETING_WEIGHT??1);
      if(!Number.isFinite(weight)||weight<0)blocked('请检查会合权重 ROUTECARE_MEETING_WEIGHT。');
      intent.weight=weight;
      intent.meetingGoal??='balanced';
    }
    if(intent.mode==='auto' || intent.legModes?.includes('auto') || intent.journey){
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
    const draft={options,recommendation,verified:!!valid.length&&!job.direct&&!decision.unverified,...report,compare,expires:Number.isFinite(expires)?expires:Date.now()+2*minute,errors:[...errors]};
    if(i.meeting){
      draft.screening=decision.screening;
      draft.evaluation=decision.evaluation;
      if(draft.verified)draft.basis=decision.basis;
    }
    // Ordinals keep their original meaning across route revisions, until the next place search.
    job.context={places:job.context?.places,options:observations(options),selected:valid.length&&!decision.unverified?recommendation:null,
      facilities:report.facilities.map(({name,address,tag})=>({name,address,tag}))};
    if(decision.unverified)return {status:'partial',message:'Agent 复核后仍未选出合规方案。以下只展示已查路线，请调整偏好或重试。',draft};
    const status=valid.length ? 'ready' : options.some(o=>o.unknown) ? 'partial' : 'conflict';
    let message=best.charging?.issue || best.reason || '已核算各段路程和到达时间';
    if(i.meeting && valid.length) {
      message='推荐 '+best.place.name+'，最长 '+best.longest+' 分钟，耗时差 '+best.spread+' 分钟';
      if(valid.length>1) {
        const other=options[best.compareWith],delta=best.total-other.total;
        message+='，与各自最快的可行路线相比，个人额外用时最多 '+best.fairness.maxExtra+' 分钟';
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
