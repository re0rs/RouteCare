import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyFields,emptyIntent} from '../intent.mjs';
import {extractMap} from '../directions.mjs';
import {planMission} from '../agents.mjs';
import {missionTrip} from '../web/mission.js';
import {routePins,routeLines} from '../web/route-scene.js';

process.env.ROUTECARE_MODEL_URL='http://127.0.0.1:1/model';
process.env.ROUTECARE_MODEL='fixture';
const minute=60000, start=Date.parse('2026-06-10T17:00:00+08:00');
test.beforeEach(t=>t.mock.method(Date,'now',()=>start));
const locations=['苏州站','东方之门','拙政园','甲入口','乙入口','剧场','主充电站','备用充电站','远充电站','老街'];
const places=locations.map((name,n)=>({id:'poi-'+n,name,city:'苏州市',adcode:'320500',type:name,
  location:'120.'+(600+n*5)+',31.329',address:name+'东门',entrance:true}));
const [station,metro,garden,gateA,gateB,theatre,charger,backup,far,street]=places;
const lookupPlace=coordinate=>places.find(p=>p.location===coordinate);
const makeJob=fields=>({id:'example',rev:1,created:start,text:'验收',budget:64,evidence:{},
  intent:applyFields(emptyIntent(),{date:'2026-06-10',mode:'car',
    ...(fields.meeting&&!fields.destination?{discovery:{target:'destination',keywords:['购物中心'],anchor:'center',radius:6000}}:{}),...fields})});

// Run the production decision loop one persisted observation at a time.
function replay(job,provider) {
  const calls=[];
  for(let stepCount=0;stepCount<100;stepCount++) {
    const decision=planMission(job);
    if(!decision.step) return {...job,...decision,calls};
    const s=decision.step;
    if(s.tool==='screenPlaces' && !job.screen) {
      job.evidence[s.key]={at:Date.now(),value:{action:'choose',indices:s.params.places.map(p=>p.index)}};
      continue;
    }
    if(s.tool==='analyze' || s.tool==='selectCharge') {
      const index=s.params.options?.length===2 && !s.params.options[1].infeasible ? 1 : 0;
      job.evidence[s.key]={at:Date.now(),value:{action:'choose',index}};
      continue;
    }
    calls.push(s);job.budget--;
    const value=s.tool==='search' ? places.filter(p=>p.name===s.params.keywords) : provider(s);
    job.evidence[s.key]=value instanceof Error ? {at:Date.now(),error:value.message,value:null} : {at:Date.now(),value};
  }
  assert.fail('规划没有在预算内结束');
}
function road(s,minutes,km) {
  const {origin,destination}=s.params;
  return {minutes,meters:km*1000,paths:[[origin,destination]],traffic:[]};
}

test('有序多程按整趟方案比选，锁定手动段，计入经停并核算每种接续',()=>{
  const job=makeJob({origin:station.name,destination:theatre.name,mode:'walk',time:'17:00',
    waypoints:[{name:garden.name,stay:15},{name:metro.name,stay:5}],legModes:['walk','auto','bus']});
  job.direct=true;
  const result=replay(job,s=>{
    if(s.tool==='selectJourney'){
      const options=s.params.options;
      assert.deepEqual(options.map(o=>o.legs[1].mode),['walk','ride','bus'],'步行抵达的途中站没有可接续的私家车');
      assert.ok(options.every(o=>o.legs.length===3 && o.legs[0].mode==='walk' && o.legs[2].mode==='bus' &&
        o.legs[1].departure==='2026-06-10T17:25'));
      return {action:'choose',index:options.findIndex(o=>o.legs[1].mode==='ride')};
    }
    if(s.tool==='forecast')return null;
    return road(s,s.tool==='ride'?12:10,3);
  });
  assert.equal(result.status,'ready');
  const option=result.draft.options[0],legs=option.reports[0].legs;
  assert.deepEqual(legs.map(l=>[l.order,l.mode,l.to.name,l.stay,(l.departure-start)/minute]),[
    [1,'walk',garden.name,15,0],[2,'ride',metro.name,5,25],[3,'bus',theatre.name,0,42]]);
  assert.equal(result.calls.filter(s=>s.tool==='selectJourney').length,1);
  assert.deepEqual(result.calls.filter(s=>s.tool==='bus' && s.params.destination===theatre.location).map(s=>s.params.time),['17-40','17-42']);
  assert.equal(option.longest,52);
  assert.equal(option.latest,start+52*minute);
  const pins=routePins(option,{},()=>[100,100]);
  assert.deepEqual(pins.map(p=>[p.text,p.editable]),[['起','origin'],['1','via0'],['2','via1'],['终','destination']]);
  assert.equal(new Set(pins.map(p=>p.offset.join(','))).size,4);
  const paths=routeLines(option,{selectedLeg:2}).filter(p=>p.detail);
  assert.ok(paths.every(p=>p.direction && (p.detail.leg.order===2?p.opacity===1:p.opacity<1)));
  assert.equal(routeLines(option,{straight:true}).length,3);
  const trip=missionTrip(result);
  assert.deepEqual(trip.days[0].nodes.map(n=>[n.mode,n.time]),[['walk','17:00'],['walk','17:10'],['ride','17:37'],['bus','17:52']]);
  assert.match(trip.days[0].nodes[1].note,/15 分钟/);
});

test('全程按需求决定只比选能走完全程的方式，决策无效不会自动退回驾车',()=>{
  const fields={origin:station.name,destination:metro.name,mode:'auto',time:'17:00',waypoints:[{name:garden.name,stay:3}]};
  const plan=index=>replay({...makeJob(fields),direct:true},s=>{
    if(s.tool==='selectJourney'){
      assert.deepEqual(s.params.options.map(o=>o.mode),['car','ride','bus']);
      assert.ok(s.params.options.every(o=>o.legs.length===2 && o.minutes===23));
      return {action:'choose',index};
    }
    if(s.tool==='forecast' || s.tool==='walk' && s.params.origin===garden.location)return null;
    return road(s,10,2);
  });
  const result=plan(2);
  assert.equal(result.status,'ready');
  assert.deepEqual(result.draft.options[0].reports[0].legs.map(l=>l.mode),['bus','bus']);
  assert.equal(plan(99).status,'blocked');
});

test('逐程失败不跳过中间站或虚构总耗时，坐标和方式严格对应站序',()=>{
  const fields={origin:station.name,destination:metro.name,mode:'walk',time:'17:00',waypoints:[{name:garden.name,stay:0}],legModes:['walk','ride']};
  const job={...makeJob(fields),direct:true};
  const result=replay(job,s=>s.tool==='ride'?null:road(s,6,1));
  assert.equal(result.status,'partial');
  const o=result.draft.options[0];
  assert.equal(o.longest,undefined);
  assert.match(o.reason,/第 2 程/);
  assert.equal(o.reports[0].legs.length,1);
  const moved=applyFields(job.intent,{point:{...gateA,key:'via0'}});
  assert.equal(moved.waypoints[0].name,gateA.name);
  assert.equal(moved.locations.via0.location,gateA.location);
  assert.throws(()=>applyFields(moved,{point:{...gateB,key:'via1'}}),/位置无效/);
  assert.throws(()=>applyFields(moved,{legModes:['walk']}),/每段行程/);
  assert.throws(()=>applyFields(moved,{waypoints:Array(7).fill({name:'某站'})}),/最多/);
});
const fixedForecast=(s,minutes,polyline)=>({data:{paths:[
  {distance:'20000',steps:[{polyline:'110,30;111,30'}]},
  {distance:'16000',steps:[{road:'东向高架',polyline}]}
],time_infos:[
  {starttime:(Number(s.params.firsttime)+60)*1000,elements:[{pathindex:'0',duration:'90'}]},
  {starttime:Number(s.params.firsttime)*1000,elements:[{pathindex:'8',duration:'2'},{pathindex:'0',duration:'1',restriction:'1'},
    {pathindex:'1',duration:String(minutes),restriction:'0',tmcs:[{status:'2',polyline}]}]}
]}});

test('未来驾车只接受对应时点、路径与同向分段，保留仅整程结果',()=>{
  const step={tool:'forecast',params:{firsttime:String(start/1000)}},polyline='120,31;121,31';
  const data=fixedForecast(step,50,polyline);
  const value=extractMap(step,data);
  assert.deepEqual([value.minutes,value.meters,value.forecastAt,value.traffic[0].status],[50,16000,start,'缓行']);
  data.data.time_infos[1].elements[2].tmcs=[{status:'畅通',polyline:'121,31;120,31'}];
  assert.deepEqual(extractMap(step,data).traffic,[]);
  delete data.data.time_infos[1].elements[2].tmcs;
  assert.equal(extractMap(step,data).minutes,50);
  data.data.time_infos[1].starttime+=30000;
  assert.equal(extractMap(step,data),null);
  const current=extractMap({tool:'car'},{route:{paths:[{distance:1000,cost:{duration:600},steps:[
    {polyline,orientation:'东',road_name:'高架',cost:{duration:300},tmcs:[{tmc_polyline:polyline,tmc_status:'拥堵'}]},
    {polyline:'121,31;120,31',orientation:'西',road_name:'高架',cost:{duration:300},tmcs:[{tmc_polyline:'121,31;120,31',tmc_status:'畅通'}]}
  ]}]}});
  assert.deepEqual(current.traffic.map(p=>[p.direction,p.status,p.window]),[['东','拥堵',[0,300]],['西','畅通',[300,600]]]);
});

test('17:00 和 17:30 比较，路径变化、硬时限和无权限试排',()=>{
  const fields={origin:station.name,destination:gateA.name,time:'17:00',deadline:'18:10',compare:true};
  for(const authorized of [true,false]) {
    const job=replay(makeJob(fields),s=>{
      if(s.tool==='car') return {...road(s,65,15),traffic:[{status:'拥堵',road:'高架'}]};
      assert.equal(s.tool,'forecast');
      return authorized?extractMap(s,fixedForecast(s,50,[s.params.origin,'120.610,31.340',s.params.destination].join(';'))):Error('高德未来驾车规划未开通（10012）');
    });
    const [c]=job.draft.compare;
    assert.equal(job.status,'ready');
    assert.equal(job.draft.options[0].slack,5);
    assert.deepEqual([c.travelDelta,c.arrivalDelta,c.option.slack,c.samePath],authorized?[-15,15,-10,false]:[0,30,-25,true]);
    assert.equal(c.arrival,start+(authorized?80:95)*minute);
    const leg=c.option.reports[0].legs[0];
    if(!authorized) {
      assert.deepEqual(leg.traffic,[]);assert.ok(leg.reference);assert.match(leg.forecastError,/10012/);
      assert.equal(job.calls.filter(s=>s.tool==='car').length,1);
    }
  }
});

test('比较经停方案时分别查询离开途经点的新时刻，停留只计一次',()=>{
  const job=makeJob({origin:station.name,destination:gateA.name,via:street.name,time:'17:00',stay:20,compare:true});
  const result=replay(job,s=>{
    const toStop=s.params.destination===street.location;
    if(s.tool==='car') return road(s,toStop?15:65,toStop?4:20);
    assert.equal(s.tool,'forecast');
    const minutes=toStop?12:s.params.origin===street.location && Number(s.params.firsttime)*1000===start+62*minute?45:50;
    return extractMap(s,fixedForecast(s,minutes,[s.params.origin,s.params.destination].join(';')));
  });
  const r=result.draft.options[0].reports[0],c=result.draft.compare[0];
  assert.deepEqual([r.stopMinutes,r.minutes,r.legs[1].forecastAt],[20,85,start+35*minute]);
  assert.equal(c.option.reports[0].legs[1].forecastAt,start+62*minute);
  assert.deepEqual([c.travelDelta,c.arrivalDelta],[-8,22]);
});

const members=[station,metro,garden].map((p,n)=>({name:['小林','小陈','小周'][n],origin:p.name,mode:['car','bus','ride'][n]}));
function transitResults(){
  const a={name:'北站',location:station.location},b={name:'中站',location:metro.location},c={name:'南站',location:gateA.location};
  const segment=(from,to,name,type,id)=>({bus:{buslines:[{id,name,type,departure_stop:from,arrival_stop:to,
    polyline:{polyline:from.location+';'+to.location}}]}});
  const subway=segment(a,b,'地铁一号线(北--南)','地铁线路','101');
  const bus=segment(b,c,'5路(地铁中站--南站)','普通公交线路','102');
  const walk={walking:{distance:'207',steps:[{polyline:{polyline:b.location+';'+c.location}}]}};
  const taxi={taxi:{price:'14',drivetime:'320',distance:'1600',polyline:{polyline:b.location+';'+c.location}}};
  const transits=[[bus],[subway,bus],[subway,taxi],[subway,walk],[subway,segment(b,c,'地铁二号线','地铁线路','103')]]
    .map((segments,n)=>({segments,cost:{duration:(30+n)*60,transit_fee:'4.0'},distance:4000,walking_distance:'207'}));
  return extractMap({tool:'bus'},{route:{transits}});
}
test('公共交通保留高德所有方案，区分地铁、公交、出租车和步行接驳',()=>{
  const first=transitResults(),all=[first,...first.alternatives];
  assert.deepEqual(all.map(t=>t.transitLabel),['公交','地铁＋公交','地铁＋出租车','地铁','地铁']);
  assert.equal(all[3].segments[1].kind,'walk');
  assert.equal(all[3].fare,4);
  assert.equal(all[4].segments[1].from.name,'中站');
  assert.deepEqual(extractMap({tool:'lineColors'},{buslines:[{id:'101',uicolor:'2c65f3'},{id:'102',uicolor:'not-a-color'}]}),{'101':'#2C65F3'});
});
test('驾车同样保留超出三条的备选，过路费缺失与零元分开',()=>{
  const paths=[undefined,0,2,8].map(tolls=>({distance:5000,cost:{duration:600,tolls}}));
  const first=extractMap({tool:'car'},{route:{paths}});
  assert.deepEqual([first,...first.alternatives].map(p=>p.tolls),[undefined,0,2,8]);
});
test('堂食先筛地点，固定公共交通也可选第 5 条，真实分段、成本及公平性依据与地图一致',()=>{
  const job=makeJob({meeting:true,people:members.slice(0,2).map(p=>({...p,mode:'bus'})),time:'17:00'});
  job.text='选一家大家时间差不多的餐厅聚餐';job.screen=true;
  const result=replay(job,s=>{
    if(s.tool==='around')return [{...gateB,name:'餐厅外送'},gateA];
    if(s.tool==='screenPlaces'){
      assert.equal(s.params.places[0].name,'餐厅外送');
      return {action:'choose',indices:[1]};
    }
    if(s.tool==='bus'){
      assert.equal(s.params.destination,gateA.location);
      return transitResults();
    }
    if(s.tool==='lineColors')return {'101':'#2C65F3','103':'#AC2340'};
    assert.equal(s.tool,'selectModes');
    const {choices}=s.params.candidates[0].members[0];
    assert.equal(choices.length,5);
    assert.equal(choices[4].fare,4);
    assert.equal(choices[4].transferCount,1);
    assert.equal(choices[4].transitLabel,'地铁');
    return {action:'choose',picks:[[{id:choices[4].id,basis:'balance'},{id:choices[3].id,basis:'transfers'}]]};
  });
  assert.equal(result.status,'ready');
  const option=result.draft.options[0],r=option.reports[0];
  assert.deepEqual([option.place.name,option.longest,option.spread,option.wait,option.total],[gateA.name,34,1,1,67]);
  assert.equal(r.compared.filter(c=>c.id===r.choiceId).length,1);
  assert.equal(r.basis,'balance');
  assert.equal(result.context.options[0].routes[0].legs[0].transitLabel,'地铁');
  const lines=routeLines(option,{focus:0});
  assert.ok(lines.some(l=>l.color==='#AC2340' && l.detail.segment.to.name==='南站'));
  assert.ok(lines.some(l=>l.detail?.segment?.kind==='walk' && l.dash.length));
  const pins=routePins(option,{focus:0},()=>[0,0]).filter(p=>p.type==='station');
  assert.deepEqual(pins.map(p=>p.text),['上','换','下']);
  assert.equal(pins[1].place.name,'中站');
  const crowded=routePins(option,{},()=>[100,100]);
  assert.ok(crowded.filter(p=>p.type==='origin').every(p=>p.offset?.some(Boolean)));
  assert.ok(crowded.filter(p=>p.type==='station').every(p=>p.shift.some(Boolean)));
});
test('无效地点索引或含糊的同方式选择不能落到默认候选',()=>{
  const job=makeJob({meeting:true,people:members.slice(0,2)});
  job.screen=true;
  assert.equal(replay(job,s=>s.tool==='around'?[gateA]:{action:'choose',indices:[2]}).status,'blocked');
  const next=makeJob({meeting:true,destination:gateA.name,people:members.slice(0,2)});
  const result=replay(next,s=>s.tool==='bus'?transitResults():s.tool==='selectModes'?{action:'choose',modes:[['car','bus']]}:road(s,30,4));
  assert.equal(result.status,'blocked');
});
test('只坐公共交通允许公交接地铁，排除出租车，硬性纯地铁限制逐人应用',()=>{
  const people=members.slice(0,2).map((p,n)=>({...p,mode:'bus',transitOnly:n?'metro':'public'}));
  const job=makeJob({meeting:true,people,destination:gateA.name,priority:'优先地铁'});
  const result=replay(job,s=>{
    if(s.tool==='bus')return transitResults();
    if(s.tool==='lineColors')return Error('颜色不可用');
    assert.equal(s.tool,'selectModes');
    const [a,b]=s.params.candidates[0].members;
    assert.deepEqual(a.choices.map(c=>c.transitLabel),['公交','地铁＋公交','地铁','地铁']);
    assert.deepEqual(b.choices.map(c=>c.transitLabel),['地铁','地铁']);
    return {action:'choose',picks:[[{id:a.choices[1].id,basis:'time'},{id:b.choices[0].id,basis:'walk'}]]};
  });
  assert.equal(result.status,'ready');
  assert.deepEqual(result.draft.options[0].reports.map(r=>r.legs[0].transitLabel),['地铁＋公交','地铁']);
  assert.ok(routeLines(result.draft.options[0],{}).some(l=>l.color==='#6755c5'));
});
test('会合不预设交通方式，逐人按时段比较高德实测路线，采纳和改时保留 Agent 决策',()=>{
  const people=members.slice(0,2).map(({name,origin})=>({name,origin}));
  const job=makeJob({meeting:true,people,destination:gateA.name,time:'17:00'});
  const provider=s=>{
    const first=s.params.origin===station.location;
    if(s.tool==='forecast')return {...road(s,18,8),forecast:true};
    if(s.tool==='car')return {...road(s,23,8),traffic:[{road:'桥',status:'拥堵'}]};
    if(s.tool==='walk')return road(s,first?12:67,first?0.9:5.6);
    if(s.tool==='ride')return road(s,first?6:25,first?1:6);
    if(s.tool==='bus'){
      assert.equal(s.params.date,'2026-06-10');
      assert.equal(s.params.time,job.intent.time.replace(':','-'));
      return first?null:{...road(s,20,7),transfers:['地铁']};
    }
    assert.equal(s.tool,'selectModes');
    const rows=s.params.candidates[0].members;
    assert.deepEqual(rows[0].choices.map(c=>c.mode),['car','walk','ride']);
    assert.equal(rows[0].choices[1].meters,900);
    assert.equal(rows[1].choices[3].minutes,20);
    assert.equal(rows[1].choices[3].departure,'2026-06-10T'+job.intent.time);
    if(job.intent.time==='17:00'){
      assert.deepEqual(rows[0].choices[0].congestion,['拥堵']);
      return {action:'choose',modes:[['walk','bus']]};
    }
    assert.equal(rows[0].choices[0].forecast,true);
    return {action:'choose',modes:[['ride','car']]};
  };
  const first=replay(job,provider);
  assert.equal(first.status,'ready');
  assert.deepEqual(first.draft.options[0].reports.map(r=>r.person.mode),['walk','bus']);
  assert.deepEqual(first.draft.options[0].reports.map(r=>r.compared.length),[3,4]);
  assert.deepEqual(missionTrip(first).members.map(m=>m.mode),['walk','bus']);
  assert.ok(job.intent.people.every(p=>!p.mode));
  job.intent=applyFields(job.intent,{time:'20:30'});
  const second=replay(job,provider);
  assert.deepEqual(second.draft.options[0].reports.map(r=>r.person.mode),['ride','car']);
  assert.equal(second.draft.options[0].total,24);
});

test('会合保留明确指定的方式，不允许选择未查到的路线',()=>{
  const people=[members[0],{name:members[1].name,origin:members[1].origin}];
  const job=makeJob({meeting:true,people,time:'17:00',destination:gateB.name});
  const result=replay(job,s=>{
    if(s.tool==='selectModes'){
      const [a,b]=s.params.candidates[0].members;
      assert.deepEqual(a.choices.map(c=>c.mode),['car']);
      assert.ok(!b.choices.some(c=>c.mode==='bus'));
      return {action:'choose',modes:[['car','bus']]};
    }
    return s.tool==='bus'?null:road(s,10,3);
  });
  assert.equal(result.status,'blocked');
  assert.match(result.message,/未核实/);
  assert.ok(!result.draft);
});
function groupProvider(s) {
  if(s.tool==='around') return s.params.keywords==='购物中心'?[gateA,gateB]:[];
  if(s.tool==='forecast') return Error('10012');
  const from=lookupPlace(s.params.origin),to=lookupPlace(s.params.destination);
  const minutes=to===theatre?(from===gateA?5:20):(to===gateA?[20,30,40]:[31,32,33])[places.indexOf(from)];
  return road(s,minutes,6);
}
test('会合候选比较、倒推出发、票务接续和成员查询复用',()=>{
  const job=makeJob({people:members,meeting:true,deadline:'18:00'});
  const first=replay(job,groupProvider);
  const best=first.draft.options[first.draft.recommendation];
  assert.equal(best.place.name,'乙入口');assert.deepEqual([best.longest,best.spread,best.total],[33,2,96]);
  assert.deepEqual(best.reports.map(r=>(r.legs[0].departure-start)/minute),[29,28,27]);
  assert.match(first.message,/小周 少走 7 分钟，全组合计多花 6 分钟/);
  job.intent=applyFields(job.intent,{booked:true,activity:theatre.name,activityDeadline:'18:10'});
  const second=replay(job,groupProvider),choice=second.draft.options[second.draft.recommendation];
  assert.deepEqual(choice.place,gateA);assert.equal(choice.onward.slack,5);
  assert.deepEqual(second.calls.map(s=>s.tool),['search','walk','walk']);
  assert.ok(!second.calls.some(s=>s.tool==='around'),'未要求查询沿途餐饮和商场');
  assert.match(second.draft.options[1].reason,/晚 10 分钟/);
  const trip=missionTrip(second);
  assert.deepEqual(trip.days[0].nodes.map(n=>[n.name,n.time]),[['甲入口','18:00'],['剧场','18:05']]);
  assert.equal(trip.members[1].mode,'bus');assert.equal(trip.days[0].nodes[1].mode,'walk');
  job.intent=applyFields(job.intent,{people:members.map((p,n)=>n===0?{...p,mode:'bus'}:p)});
  const changed=replay(job,groupProvider);
  // The primary estimate and the departure worked back from 18:00 are distinct transit queries.
  assert.deepEqual(changed.calls.map(s=>s.params.time).sort(),['17-00','17-00','17-29','17-40']);
  assert.ok(changed.calls.every(s=>s.tool==='bus' && s.params.origin===station.location));
});

test('会合硬上限、缺成员路线和缺验票时限分别说明',()=>{
  const limited=replay(makeJob({people:members,meeting:true,deadline:'18:00',limit:30}),groupProvider);
  assert.equal(limited.status,'conflict');assert.match(limited.draft.options[1].reason,/超过个人上限 3 分钟/);
  const missing=replay(makeJob({people:members,meeting:true,deadline:'18:00'}),s=>s.tool==='ride'?null:groupProvider(s));
  assert.equal(missing.status,'partial');assert.ok(missing.draft.options.every(o=>o.unknown));
  const tickets=replay(makeJob({people:members,meeting:true,time:'17:00',booked:true,activity:theatre.name}),groupProvider);
  assert.equal(tickets.status,'partial');assert.match(tickets.message,/补充最晚入场时刻/);
  assert.ok(tickets.draft.options[0].onward.leg.minutes>0);
});

function evProvider(s) {
  if(s.tool==='around') return s.params.keywords==='充电站'?[charger,backup,far]:[];
  if(s.tool==='forecast') return Error('10012');
  if(s.tool!=='car') return road(s,12,1);
  const from=lookupPlace(s.params.origin),to=lookupPlace(s.params.destination);
  const km=to===street?18:from===charger && to===backup?25:to===charger?105:to===backup?115:to===far?125:from===charger?95:200;
  return road(s,Math.round(km/2),km);
}
const battery={ev:true,range:160,reserve:40,target:300,chargeMinutes:30};
test('续航按入口实际路程逐段扣减，拒绝不可接续的备用站和超出 3 公里的改动',()=>{
  const job=makeJob({origin:station.name,destination:gateB.name,time:'17:00',...battery});
  const base=replay(job,evProvider);
  assert.equal(base.status,'ready');
  const [o]=base.draft.options;
  assert.deepEqual([o.charging.budget,o.charging.stops[0].remaining,o.charging.stops[0].backup,o.charging.remaining],[120,55,null,205]);
  assert.deepEqual(o.charging.stops[0].rejectedBackups,[{name:backup.name,extra:25,total:130,budget:120}]);
  assert.equal(o.charging.stations.find(s=>s.station===far).over,5);
  assert.equal(o.reports[0].stopMinutes,30);
  job.intent=applyFields(job.intent,{via:street.name,stay:20});
  assert.deepEqual([job.intent.destination,job.intent.via,job.intent.stay,job.intent.reserve],[gateB.name,street.name,20,40]);
  const edit=replay(job,evProvider);
  assert.equal(edit.status,'partial');assert.match(edit.message,/超出里程预算 3 公里/);
  assert.deepEqual(edit.draft.options[0].charging.stops,[]);
  assert.equal(edit.draft.options[0].charging.remaining,undefined);
  assert.ok(edit.calls.some(s=>s.role==='拆解' && s.label.includes('提前查找充电站')));
  job.intent=applyFields(job.intent,{via:'',target:180});
  assert.equal(replay(job,evProvider).draft.options[0].charging.remaining,85);
});

test('同一会合行程中只有纯电成员核验补能，采纳后保留各自的起点与站序',()=>{
  const people=[{...members[0],...battery},members[1]];
  const job=replay(makeJob({people,meeting:true,destination:gateB.name,time:'17:00'}),evProvider);
  assert.equal(job.status,'ready');
  assert.ok(job.calls.filter(s=>s.tool==='car').every(s=>s.params.cartype==='1'));
  const trip=missionTrip(job);
  assert.deepEqual(trip.members.map(p=>p.stops.map(s=>s.name)),[[charger.name],[]]);
  assert.equal(trip.members[1].origin.name,metro.name);
  assert.equal(trip.meetingNodeId,trip.days[0].nodes[0].id);
});
