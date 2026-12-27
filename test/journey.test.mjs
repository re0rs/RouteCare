import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyFields,emptyIntent} from '../intent.mjs';
import {planMission} from '../agents.mjs';
import {extractMap} from '../directions.mjs';
import {journeyMetrics} from '../journey.mjs';
process.env.ROUTECARE_MODEL='fixture';
process.env.ROUTECARE_MODEL_URL='http://127.0.0.1:1/model';
const nodes=['甲站','乙站','丙站','丁站'].map((name,n)=>({name,location:'116.'+(300+n*10)+',39.91',adcode:'110105',citycode:'010'}));
const depart=Date.parse('2026-12-28T17:00:00+08:00');
function run(fields,provider,direct=true){
  const job={id:'test',rev:1,created:depart,direct,text:'规划出行',budget:64,evidence:{},
    intent:applyFields(emptyIntent(),{origin:nodes[0].name,destination:nodes[2].name,mode:'bus',...fields})};
  const calls=[];
  for(let n=0;n<=64;n++){
    const r=planMission(job);
    if(!r.step)return {...r,calls};
    const s=r.step;calls.push(s);job.budget--;
    let value=s.tool==='search'?nodes.filter(p=>p.name===s.params.keywords):provider(s.tool,s.params);
    if(value===undefined && (s.tool==='analyze'||s.tool==='selectJourney'))value={action:'choose',index:0};
    job.evidence[s.key]={at:Date.now(),value:value??null};
  }
  assert.fail('超过单轮预算');
}
const leg=(minutes,mode='walk')=>({mode,minutes,seconds:minutes*60,meters:minutes*80,traffic:[],paths:[]});
const transit=(minutes,start,end)=>({...leg(minutes,'bus'),segments:[{kind:'walk',seconds:start*60,meters:start*80},
  {kind:'metro',seconds:(minutes-start-end)*60},{kind:'walk',seconds:end*60,meters:end*80}],
  transfers:['轨道交通'],transferCount:0,walkingMeters:(start+end)*80,transitLabel:'地铁'});
const via={waypoints:[{name:'乙站',stay:0}],legModes:['auto','auto'],mode:'auto'};

test('TEST-RTE-001 按出发日选天气，少走路允许多花十分钟，超过一分钟就排除',()=>{
  const city='甲市',adcode=nodes[0].adcode,date='2026-12-29';
  const live={city,adcode,weather:'雪',temperature:'-7',windpower:'3',reporttime:'2026-12-28 17:00:00'};
  assert.deepEqual(extractMap({tool:'weather'},{lives:[live]}),
    {city,adcode,weather:'雪',temperature:'-7',wind:'3',reporttime:live.reporttime});
  assert.equal(extractMap({tool:'weather'},{lives:[],forecasts:[]}),null);
  const r=run({date,time:'09:00',journey:{cold:true,goal:'lessWalking',extraMinutes:10}},(tool,p)=>{
    if(tool==='weather'){
      assert.deepEqual(p,{city:adcode,extensions:'all'});
      return extractMap({tool},{forecasts:[{city,adcode,casts:[{date:'2026-12-28',dayweather:'晴'},{date,dayweather:'雪'}]}]});
    }
    if(tool==='bus')return p.strategy==='3'?{...transit(35,4,1),alternatives:[transit(36,1,1)]}:transit(25,9,1);
    if(tool==='selectJourney'){
      assert.equal(p.objective.minimum,400);
      return {action:'choose',index:p.objective.indices[0]};
    }
  });
  assert.equal(r.status,'ready');
  assert.deepEqual(r.draft.options.map(o=>o.total),[35,25]);
  const {weather}=r.draft.options[0].journey;
  assert.equal(weather.length,1);
  assert.equal(weather[0].date,date);
  assert.equal(weather[0].dayweather,'雪');
});

test('TEST-RTE-002 硬性避开阶梯，区分经过、数据缺失和已核实避开',()=>{
  const check=walkSteps=>run({mode:'walk',journey:{avoidWalkTypes:[20],requireAvoid:true}},(tool,p)=>{
    if(tool==='walk'){
      assert.equal(p.alternative_route,'3');
      assert.ok(p.show_fields.split(',').includes('navi'));
      return {...leg(12),walkSteps};
    }
  });
  const conflict=check([{type:0},{type:20}]);
  assert.equal(conflict.status,'conflict');
  assert.match(conflict.draft.options[0].reason,/仍经过/);
  const unknown=check([{type:0},{}]);
  assert.equal(unknown.status,'partial');
  assert.match(unknown.draft.options[0].reason,/数据不完整/);
  const ok=check([{type:4,location:nodes[1].location},{type:4},{type:0}]);
  assert.equal(ok.status,'ready');
  const {features}=ok.draft.options[0].journey;
  assert.deepEqual(features.map(f=>[f.leg,f.type,f.location]),[[1,4,nodes[1].location]]);
});

test('TEST-RTE-003 少换乘排除出租车接驳，限定地铁时不混入普通公交',()=>{
  const service=(minutes,kind)=>{
    const route=transit(minutes,2,1);
    route.segments[1].kind=kind;
    return route;
  };
  for(const transit of ['public','metro']){
    const r=run({journey:{goal:'transfers',transit}},(tool,p)=>{
      if(tool==='bus'){
        if(p.strategy==='2')return service(35,'bus');
        if(p.strategy==='7')return service(40,'metro');
        const mixed=service(27,'metro');
        mixed.segments.splice(2,0,{kind:'metro',seconds:240});
        mixed.segments[1].seconds-=240;
        return {...mixed,transferCount:1,alternatives:[service(16,'taxi')]};
      }
      if(tool==='selectJourney'){
        assert.equal(p.objective.minimum,0);
        return {action:'choose',index:p.objective.indices[0]};
      }
    });
    assert.equal(r.status,'ready');
    assert.deepEqual(r.draft.options.map(o=>o.total),[transit==='metro'?40:35,27]);
    assert.equal(r.draft.options[0].journey.transferCount,0);
  }
});

test('TEST-RTE-004 经过途经点仍连续计时，只有明确休息且停留才中断',()=>{
  for(const [stay,rest,expected] of [[5,false,'conflict'],[0,true,'conflict'],[5,true,'ready']]){
    const r=run({mode:'walk',waypoints:[{name:nodes[1].name,stay,rest}],journey:{maxWalkMinutes:8}},
      tool=>tool==='walk'?leg(8):undefined);
    assert.equal(r.status,expected);
    const [o]=r.draft.options;
    assert.equal(o.journey.maxWalkSeconds,expected==='ready'?480:960);
    assert.equal(o.total,16+stay);
  }
});

test('TEST-RTE-005 跨午夜后按抵达加停留查询次日公交，接驳步行不重复计入总时长',()=>{
  const r=run({mode:'walk',date:'2026-12-28',time:'23:45',waypoints:[{name:nodes[1].name,stay:21}],
    legModes:['walk','bus']},tool=>{
    if(tool==='walk')return leg(8);
    if(tool==='bus')return transit(27,3,2);
  });
  assert.equal(r.status,'ready');
  const bus=r.calls.find(s=>s.tool==='bus').params;
  assert.equal(bus.date,'2026-12-29');
  assert.equal(bus.time,'00-14');
  assert.equal(r.draft.options[0].total,56);
  assert.equal(r.draft.options[0].journey.walkSeconds,13*60);
});

test('TEST-RTE-006 非零距离接驳的无效耗时不能通过连续步行上限',()=>{
  const check=(duration,distance=900)=>run({journey:{maxWalkMinutes:8}},tool=>{
    if(tool==='bus')return extractMap({tool},{route:{transits:[{
      distance:6000,duration:2100,walking_distance:distance,
      segments:[{walking:{distance,duration}},{bus:{buslines:[{type:'地铁线路',name:'地铁1号线',duration:1200}]}}]
    }]}});
  });
  assert.equal(check('480').status,'ready');
  assert.equal(check('481').status,'conflict');
  assert.equal(check('0',0).status,'ready');
  const invalid=[undefined,null,'','  ',[],0,'0',false];
  const results=invalid.map(duration=>check(duration));
  assert.deepEqual(results.map(r=>r.status),invalid.map(()=>'partial'));
  for(const r of results){
    assert.equal(r.draft.options[0].journey.walkTimeKnown,false);
    assert.match(r.message,/连续步行数据不完整/);
    assert.ok(!r.calls.some(s=>s.tool==='selectJourney'));
  }
});

test('TEST-RTE-007 运营方未给出换乘次数时不能按零次通过上限',()=>{
  const r=run({journey:{maxTransfers:0}},tool=>{
    if(tool==='bus')return {...transit(30,2,1),transferCount:undefined};
  });
  assert.equal(r.status,'partial');
  assert.match(r.message,/换乘数据不完整/);
});

test('TEST-RTE-008 空数组不能把已知接驳距离或未识别的步行设施改成零',()=>{
  const bus=run({journey:{maxWalkMeters:500}},tool=>{
    if(tool==='bus')return extractMap({tool},{route:{transits:[{
      distance:6000,duration:2100,walking_distance:[],
      segments:[{walking:{distance:900,duration:650}},{bus:{buslines:[{type:'地铁线路',name:'地铁1号线'}]}}]
    }]}});
  });
  assert.equal(bus.status,'conflict');
  assert.equal(bus.draft.options[0].journey.walkingMeters,900);
  const walk=run({mode:'walk',journey:{avoidWalkTypes:[20],requireAvoid:true}},tool=>{
    if(tool==='walk')return extractMap({tool},{route:{paths:[{distance:260,duration:220,
      steps:[{navi:{walk_type:[]}}]}]}});
  });
  assert.equal(walk.status,'partial');
  assert.match(walk.message,/步行设施数据不完整/);
});

test('TEST-RTE-009 汇总少报不能抹掉已经走过的路，允许一米的舍入误差',()=>{
  const check=walkingMeters=>run({journey:{maxWalkMeters:500}},tool=>{
    if(tool==='bus')return {...transit(30,8,2),walkingMeters};
  });
  for(const total of [0,400]){
    const r=check(total);
    assert.equal(r.status,'conflict');
    assert.equal(r.draft.options[0].journey.walkingMeters,800);
    assert.equal(r.draft.options[0].journey.walkDistanceKnown,false);
  }
  const rounded=journeyMetrics([{...transit(30,8,2),walkingMeters:799}]);
  assert.equal(rounded.walkingMeters,799);
  assert.equal(rounded.walkDistanceKnown,true);
});

test('TEST-RTE-010 候选超限时保留最快和唯一无阶梯的路线，并标明截断',()=>{
  const choices=Array.from({length:12},(_,n)=>({...leg(10+n),walkSteps:[{type:n===11?0:20}]}));
  const r=run({mode:'walk',journey:{avoidWalkTypes:[20]}},tool=>{
    if(tool==='walk')return {...choices[0],alternatives:choices.slice(1)};
  });
  assert.equal(r.status,'ready');
  const {options}=r.draft;
  assert.equal(options.length,10);
  assert.ok(options.every(o=>o.journey.truncated));
  assert.ok(options.some(o=>o.total===10));
  assert.ok(options.some(o=>o.total===21&&o.journey.typesKnown&&!o.journey.features.length));
});

test('连续步行按秒跨站累计，乘车中断步行，缺失时长不能猜为零',()=>{
  const m=journeyMetrics([leg(9),leg(6)]);
  assert.equal(m.maxWalkSeconds,900);
  assert.equal(journeyMetrics([transit(14,3,2),leg(6)]).maxWalkSeconds,480);
  const bus=transit(14,3,2);delete bus.segments[0].seconds;
  assert.equal(journeyMetrics([bus]).walkTimeKnown,false);
});

test('多程保留完整组合，上一段最快但接续后超限的路线不进入最终选择',()=>{
  let received;
  const r=run({...via,journey:{maxWalkMinutes:10,allowedModes:['walk','bus']}},(tool,p)=>{
    const first=p.origin===nodes[0].location;
    if(tool==='walk')return leg(first?9:6);
    if(tool==='bus')return transit(first?14:16,3,2);
    if(tool==='selectJourney'){
      received=p.options;
      return {action:'choose',index:p.options.findIndex(o=>o.minutes===20)};
    }
  });
  assert.equal(r.status,'ready');
  assert.deepEqual(received.map(o=>o.minutes).sort(),[20,30]);
  assert.ok(received.every(o=>o.legs.length===2));
  assert.deepEqual(r.draft.options[0].reports[0].legs.map(l=>l.mode),['bus','walk']);
  assert.equal(r.draft.options[0].journey.maxWalkSeconds,480);
  assert.ok(r.calls.some(s=>s.tool==='bus'&&s.params.time==='17-14'));
});

test('少步行按策略补查、去重，保留较快备选。天气故障不放宽步行限制',()=>{
  const r=run({journey:{goal:'shortWalks',weather:true,maxWalkMinutes:8}},(tool,p)=>{
    if(tool==='bus'){
      assert.equal(p.city1,'010');
      return p.strategy==='3'?{...transit(39,6,0),alternatives:[transit(39,6,0),transit(44,5,0)]}:transit(26,14,5);
    }
    if(tool==='analyze'){
      assert.deepEqual(p.options.map(x=>x.journey.maxWalkSeconds).sort(),[300,360]);
      return {action:'choose',index:1};
    }
  },false);
  assert.equal(r.status,'ready');
  assert.ok(r.calls.some(s=>s.tool==='weather'));
  assert.equal(r.draft.options.length,2);
  assert.equal(r.draft.options[r.draft.recommendation].journey.maxWalkSeconds,300);
});
test('无障碍、事故率或照明没有证据时不输出安全保证，硬条件阻止采用',()=>{
  const r=run({mode:'car',journey:{majorRoads:true,safety:['crashRate','incidents'],requireSafety:true}},(t,p)=>{
    if(t==='car')return leg(14,'car');
  });
  assert.equal(r.status,'partial');
  assert.match(r.message,/事故/);
  assert.ok(r.calls.some(s=>s.params.strategy==='37'));
  const walk=run({mode:'walk',journey:{safety:['lighting']}},t=>t==='walk'?leg(9):undefined);
  assert.match(walk.draft.options[0].journey.notices.join(''),/照明/);
});
test('原始步行步骤保留真实类型、位置和秒数，未返回类型时保持未知',()=>{
  const raw=extractMap({tool:'walk'},{route:{paths:[{cost:{duration:61},distance:88,steps:[
    {navi:{walk_type:'4'},polyline:'116.2,39.9;116.3,39.9',cost:{duration:10}},
    {polyline:'116.3,39.9;116.4,39.9',cost:{duration:51}}]}]}});
  assert.equal(raw.seconds,61);
  assert.equal(raw.walkSteps[0].type,4);
  assert.equal(raw.walkSteps[1].type,undefined);
  assert.equal(raw.walkSteps[0].location,'116.2,39.9');
});

test('用户授权后才调整站序，站点的停留时长随地点移动，锁定站序时不改',()=>{
  for(const optimizeOrder of [false,true]){
    const r=run({mode:'walk',waypoints:[{name:'乙站',stay:2},{name:'丁站',stay:7}],journey:{goal:'fastest',optimizeOrder}},(t,p)=>{
      if(t==='walk')return leg(p.origin===nodes[0].location&&p.destination===nodes[1].location?30:5);
      if(t==='analyze')return {action:'choose',index:p.objective.indices[0]};
    },false);
    assert.equal(r.status,'ready');
    const best=r.draft.options[r.draft.recommendation];
    assert.equal(best.total,optimizeOrder?24:49);
    assert.deepEqual(best.stops.slice(1,-1).map(x=>[x.place.name,x.stay]),optimizeOrder?[['丁站',7],['乙站',2]]:[['乙站',2],['丁站',7]]);
  }
});
test('明确修改为最快时复核旧目标，所有备选仍须遵守连续步行上限',()=>{
  const r=run({journey:{goal:'fastest',cold:true,maxWalkMinutes:12}},(t,p)=>{
    if(t==='bus')return {...transit(39,6,0),alternatives:[transit(26,14,5),transit(32,11,0)]};
    if(t==='analyze')return {action:'choose',index:p.validation?p.objective.indices[0]:0};
  },false);
  assert.equal(r.status,'ready');
  assert.equal(r.draft.options[r.draft.recommendation].total,32);
  assert.equal(r.draft.options.length,2);
  assert.equal(r.calls.filter(s=>s.tool==='analyze').length,2);
});
test('七程自动比选遵守单轮预算，不会在步行后凭空取到私家车',()=>{
  const r=run({mode:'auto',legModes:Array(7).fill('auto'),
    waypoints:['乙站','丁站','丙站','乙站','丁站','甲站'].map(name=>({name,stay:1}))},(t,p)=>{
    if(t==='walk')return leg(8);
    if(t==='bus')return transit(7,2,1);
    if(t==='ride')return leg(5,'ride');
    if(t==='car')return leg(4,'car');
  });
  assert.equal(r.status,'ready');assert.ok(r.calls.length<64);
  for(const o of r.draft.options){
    let parked=nodes[0].location;
    for(const l of o.reports[0].legs)if(l.mode==='car'){
      assert.equal(parked,l.from.location);
      parked=l.to.location;
    }
  }
});
