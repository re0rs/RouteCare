import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planMission} from '../agents.mjs';
import {emptyIntent} from '../intent.mjs';
import {mapSnapshot} from '../conversation.mjs';

process.env.NODE_ENV='test';
process.env.ROUTECARE_MODEL_URL='http://127.0.0.1:1/model';
process.env.ROUTECARE_MODEL='unit-test';
const journey=text=>({text,modelInput:text,created:Date.now(),rev:1,budget:64,intent:emptyIntent(),evidence:{}});
const supply=(job,s,value)=>{job.evidence[s.key]={at:Date.now(),value};};
const origin={name:'南门',location:'108.12,30.01'};
const places=[{name:'甲展厅',location:'108.11,30.02'},{name:'乙展厅',location:'108.10,30.05'}];

function interpret(job,workflow,fields,extra={}){
  const {step}=planMission(job);
  assert.equal(step.tool,'decompose');
  supply(job,step,{action:'plan',workflow,fields,...extra});
  return planMission(job);
}
const localSearch={nearby:{keywords:['咖啡馆'],radius:1800}};
const here={name:'我的位置',location:'108.13,30.04',adcode:'320500'};

test('会合日期必须覆盖每位成员，漏填的过往时刻由 Agent 复核，不能按今天算明天',()=>{
  const job={...journey('明天 17 点两人一起出发'),created:Date.parse('2026-12-31T21:00:00+08:00')};
  const fields={people:[{name:'甲',origin:'东门',time:'17:00'},{name:'乙',origin:'西门',time:'17:00'}],destination:'餐厅'};
  const {step}=interpret(job,'meeting',fields);
  assert.equal(step.tool,'decompose');
  assert.equal(step.params.calendar.tomorrow,'2027-01-01');
  assert.match(step.params.validation,/日期/);
  supply(job,step,{action:'plan',workflow:'meeting',fields:{...fields,date:'2027-01-01'}});
  assert.equal(planMission(job).step.tool,'search');
  assert.equal(job.intent.date,'2027-01-01');
});

test('快照仅接受有效地图来源，不接纳越界点和伪造结果引用',()=>{
  const snapshot=mapSnapshot({device:{...here,cached:true},selected:origin,map:{location:'999,90'},result1:origin});
  assert.equal(snapshot.device.name,'上次定位');
  assert.equal(snapshot.selected.location,origin.location);
  assert.deepEqual(Object.keys(snapshot),['device','selected']);
  const job={...journey('查询'),mapContext:snapshot,manual:{points:[{...origin,key:'origin'}]}};
  const decision=interpret(job,'nearby',{...localSearch,origin:'@device',point:{...here,key:'origin'}});
  assert.equal(decision.step.params.location,origin.location);
  assert.equal(job.intent.locations.origin.name,origin.name);
});

test('改变周边范围保留已确认的中心，切换多程后普通路线不沿用旧分程方式',()=>{
  const job={...journey('搜索'),mapContext:{device:here}};
  const {step}=interpret(job,'nearby',localSearch);
  supply(job,step,places);planMission(job);
  job.rev++;job.modelInput='扩大到5公里';
  const larger=interpret(job,'nearby',{nearby:{keywords:['咖啡馆'],radius:5000}});
  assert.equal(larger.step.params.location,here.location);
  assert.equal(larger.step.params.radius,'5000');
  job.rev++;job.modelInput='改成多程';
  interpret(job,'multi',{destination:'东站',waypoints:[{name:'甲'}],legModes:['walk','bus']});
  job.rev++;job.modelInput='全程骑行';
  interpret(job,'route',{mode:'ride'});
  assert.equal(job.intent.legModes,undefined);
  assert.equal(job.intent.mode,'ride');
});

test('对话检索直接查周边，不询问交通方式，第二家可接续算路且不向模型暴露精确定位',()=>{
  const job={...journey('附近有什么咖啡馆'),mapContext:{device:here}};
  const first=planMission(job).step;
  assert.equal(first.params.references['@device'].name,here.name);
  assert.ok(!JSON.stringify(first.params).includes(here.location));
  const {step}=interpret(job,'nearby',localSearch);
  assert.equal(step.tool,'around');
  assert.equal(step.params.location,here.location);
  assert.equal(step.params.radius,'1800');
  supply(job,step,places);
  const list=planMission(job);
  assert.equal(list.status,'ready');
  assert.deepEqual(list.places.items,places);
  assert.equal(list.draft,undefined);
  job.modelInput='步行去第二家';job.rev++;
  const params=planMission(job).step.params;
  assert.equal(params.references['@result2'].name,places[1].name);
  assert.ok(!JSON.stringify(params).includes(here.location));
  const next=interpret(job,'route',{destination:'@result2',mode:'walk'});
  assert.equal(next.step.tool,'walk');
  assert.equal(next.step.params.origin,here.location);
  assert.equal(next.step.params.destination,places[1].location);
  assert.equal(job.intent.nearby,undefined);
  supply(job,next.step,{minutes:5,meters:360,paths:[],traffic:[]});
  const analysis=planMission(job).step;
  assert.ok(!JSON.stringify(analysis.params).includes(here.location));
  supply(job,analysis,{action:'choose',index:0});
  assert.equal(planMission(job).status,'ready');
  job.modelInput='换第一家';job.rev++;
  const swapped=interpret(job,'route',{destination:'@result1'});
  assert.equal(swapped.step.params.destination,places[0].location);
});

test('由 Agent 选择查充电站或长途补能，切换后不沿用旧成员、交通方式或地点',()=>{
  const job={...journey('换个需求'),mapContext:{device:here}};
  job.intent={...emptyIntent(),meeting:true,people:[{origin:'旧起点'}],mode:'bus',destination:'旧目标'};
  const next=interpret(job,'charge',{nearby:{keywords:['充电站'],radius:4000},origin:'@device'});
  assert.equal(next.step.tool,'around');
  assert.equal(next.step.params.keywords,'充电站');
  assert.equal(job.intent.meeting,undefined);
  supply(job,next.step,[]);
  const empty=planMission(job);
  assert.equal(empty.status,'partial');
  assert.deepEqual(empty.places.items,[]);
  job.modelInput='开电车去西站，途中补电';job.rev++;
  const ev=interpret(job,'ev',{destination:'西站'},{action:'ask',question:'当前续航和保留里程分别是多少？'});
  assert.equal(job.intent.ev,true);
  assert.equal(job.intent.mode,'car');
  assert.match(ev.message,/续航/);
  assert.equal(job.intent.nearby,undefined);
});

test('有明确出发地时优先原话，没有设备定位不能偷用地图中心',()=>{
  const job={...journey('自己选方式'),mapContext:{device:here}};
  const explicit=interpret(job,'route',{origin:'南门',destination:'展厅',mode:'auto'});
  assert.equal(explicit.step.params.keywords,'南门');
  const missing={...journey('查我附近'),mapContext:{map:origin}};
  const result=interpret(missing,'nearby',localSearch);
  assert.equal(result.status,'question');
  assert.match(result.message,/位置|地点|定位/);
  missing.modelInput='地图中心';missing.rev++;
  const follow=interpret(missing,'nearby',{origin:'@map'});
  assert.equal(follow.step.params.location,origin.location);
});

test('多程、会合复用定位引用，非法模型结果不产生地图查询',()=>{
  const job=()=>({...journey('规划'),mapContext:{device:here,selected:origin}});
  const multi=job();
  interpret(multi,'multi',{waypoints:[{name:'@selected'}],destination:'西站',legModes:['walk','auto']});
  assert.equal(multi.intent.locations.via0.location,origin.location);
  assert.equal(multi.intent.locations.origin.location,here.location);
  const meeting=job();
  interpret(meeting,'meeting',{people:[{name:'我',origin:'@device'},{name:'同伴',origin:'北门'}],destination:'场馆'});
  assert.equal(meeting.intent.locations.person0.location,here.location);
  assert.equal(meeting.intent.meeting,true);
  assert.equal(interpret(job(),'nearby',{nearby:{keywords:['馆'],radius:99999}}).status,'blocked');
  assert.equal(interpret(job(),'made-up',{}).status,'blocked');
  assert.equal(interpret(job(),'route',{destination:'@result9',mode:'car'}).status,'question');
});

test('起点缺公交区划时按坐标查询，不把设备定位地名当成搜索词',()=>{
  const job={...journey('坐公交去选中的店'),mapContext:{device:{...here,adcode:''},selected:{...origin,adcode:'110107'}}};
  const {step}=interpret(job,'route',{destination:'@selected',mode:'bus'});
  assert.equal(step.tool,'reverse');
  assert.equal(step.params.location,here.location);
  supply(job,step,'110101');
  const bus=planMission(job).step;
  assert.equal(bus.tool,'bus');
  assert.equal(bus.params.city1,'110101');
  assert.equal(bus.params.city2,'110107');
});

test('手动起终点和方式只查高德，保留原顺序且不伪造推荐',()=>{
  const job={...journey('用户指定地点'),direct:true,modelInput:null};
  Object.assign(job.intent,{origin:origin.name,destination:places[0].name,mode:'car',locations:{origin,destination:places[0]}});
  const {step}=planMission(job);
  assert.equal(step?.tool,'car');
  const route=minutes=>({minutes,meters:2000,traffic:[],paths:[]});
  supply(job,step,{...route(13),alternatives:[route(11),route(12)]});
  const result=planMission(job);
  assert.equal(result.status,'ready',result.message);
  assert.equal(result.draft.verified,false);
  assert.deepEqual(result.draft.options.map(o=>o.longest),[13,11,12]);
  assert.equal(job.evidence[step.key].value.alternatives.length,2);
});

test('同一句用户输入可由 Agent 请求澄清或选择不同真实选项，执行器不擅自按距离排序',()=>{
  for(const selection of ['ask',0,1,99]) {
    const job=journey('苏州站步行去老街，17:00前回站');
    let {step}=planMission(job);
    assert.equal(step.tool,'decompose');
    assert.deepEqual(job.intent,emptyIntent());
    if(selection==='ask') {
      supply(job,step,{action:'ask',question:'请确认你要去的展厅。'});
      assert.equal(planMission(job).message,'请确认你要去的展厅。');
      continue;
    }
    supply(job,step,{action:'plan',fields:{mode:'ride',origin:origin.name,roundTrip:true,stay:12,
      point:{key:'origin',location:'1,2'},discovery:{target:'via',keywords:['漆艺展厅'],anchor:'origin',radius:3700}}});
    for(let turn=0;turn<10;turn++) {
      const decision=planMission(job);
      step=decision.step;
      if(!step) {
        if(selection===99){
          assert.equal(decision.status,'blocked');
          assert.equal(decision.draft,undefined);
        } else {
          assert.equal(decision.status,'ready');
          assert.ok(decision.message.includes('共 '+[32,52][selection]+' 分钟'));
          assert.ok(!decision.message.includes('虚构'));
          assert.equal(decision.draft.recommendation,selection);
          assert.equal(decision.draft.options[selection].candidate.name,places[selection].name);
        }
        break;
      }
      if(step.tool==='search'){
        assert.equal(step.params.keywords,origin.name);supply(job,step,[origin]);
      } else if(step.tool==='around'){
        assert.equal(step.params.keywords,'漆艺展厅');
        assert.equal(step.params.radius,'3700');
        assert.equal(step.params.location,origin.location);
        supply(job,step,places);
      } else if(step.tool==='ride') {
        const minutes=Object.values(step.params).includes(places[0].location)?10:20;
        supply(job,step,{minutes,meters:1000,paths:[],traffic:[]});
      } else {
        assert.equal(step.tool,'analyze');
        assert.deepEqual(step.params.options.map(o=>o.totalMinutes),[32,52]);
        supply(job,step,{action:'choose',index:selection,reason:'虚构的耗时 91 分钟'});
      }
      assert.ok(turn<9);
    }
  }
});

test('模型未配置、响应无效均停止智能规划，不返回预置地点',()=>{
  const job=journey('我想和朋友会合');
  const name=process.env.ROUTECARE_MODEL;
  try {
    process.env.ROUTECARE_MODEL='';
    assert.equal(planMission(job).status,'blocked');
  } finally {process.env.ROUTECARE_MODEL=name;}
  const {step}=planMission(job);
  supply(job,step,{action:'plan',fields:{mode:'invented'}});
  assert.equal(planMission(job).status,'blocked');
  assert.deepEqual(job.intent,emptyIntent());
});

test('仅填成员时接受 Agent 的候选检索，未指定的方式须等算路后再选',()=>{
  const job=journey('推荐会合点和出行方式');
  job.manual={meeting:true,people:[{name:'我',origin:'甲站'},{name:'朋友',origin:'乙站'}]};
  const discovery={target:'destination',anchor:'center',keywords:['展馆'],radius:2000};
  const {step}=planMission(job);
  supply(job,step,{action:'plan',fields:{meeting:true,destination:{discovery},
    people:job.manual.people.map(p=>({...p,mode:'walk'}))}});
  const next=planMission(job);
  assert.equal(next.step.tool,'search');
  assert.deepEqual(job.intent.discovery,discovery);
  assert.deepEqual(job.intent.people.map(p=>p.mode),['','']);
});
