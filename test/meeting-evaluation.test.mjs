import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assessMeetings,meetingCenters} from '../meeting-evaluation.mjs';
import {applyFields,emptyIntent} from '../intent.mjs';
import {planMission} from '../agents.mjs';
import {meetingReason} from '../web/journey-view.js';

process.env.ROUTECARE_MODEL='fixture';
process.env.ROUTECARE_MODEL_URL='http://127.0.0.1:1/model';
const times=[[51,82,21],[66,73,53],[74,72,54],[38,72,38]];
function plan(values){
  return {reports:values.map(minutes=>({minutes})),total:values.reduce((a,b)=>a+b),longest:Math.max(...values)};
}
test('复算四店基线、补查、未知及权重变化，单一可行地点不声称公平',()=>{
  const rows=times.map(plan);
  const results=assessMeetings([...rows,{unknown:true},{...plan([2,2,2]),reason:'硬条件'}],1);
  assert.deepEqual(results.baseline,[38,72,21]);
  assert.deepEqual(results.range,[36,10,33]);
  assert.deepEqual(rows.map(o=>o.fairness.maxExtra),[13,32,36,17]);
  assert.deepEqual(rows.map(o=>o.fairness.score),[64.33,96,102.67,66.33]);
  assert.deepEqual(rows[0].fairness.extra,[13,10,0]);
  assert.deepEqual(results.leaders.score,[0]);
  assert.deepEqual(assessMeetings(rows,.5).leaders.score,[0,3]);
  assert.deepEqual(assessMeetings(rows.slice(0,2),1).baseline,[51,73,21]);
  assert.equal(assessMeetings([rows[0]],1).comparable,false);
  assert.equal(assessMeetings([{unknown:true}],1),undefined);
});
test('保护远者与避免无意义绕行，交换成员次序不改变参考结论',()=>{
  for(const [values,choice] of [[[[22,60,25],[48,58,49]],0],[[[80,10,10],[40,32,32]],1],[[[30,45,60],[55,58,62]],0]]){
    for(const group of [values,values.map(v=>v.toReversed())]){
      assert.deepEqual(assessMeetings(group.map(plan),1).leaders.score,[choice]);
    }
  }
});

const points=['甲站','乙站','丙站','东店','西店','北店'].map((name,n)=>({name,id:String(n),location:(110+n*.4)+','+(30+n*n*.1),adcode:'110100'}));
const origins=points.slice(0,3),places=points.slice(3);
const people=origins.map(p=>({name:p.name[0],origin:p.name,mode:'bus'}));
const discovery={keywords:['餐厅'],radius:3000,anchor:'center',target:'destination'};
const now=Date.parse('2026-12-27T17:00:00+08:00');
const job=(fields={})=>({id:'qa',rev:1,created:now,text:'选一家大家方便的餐厅',budget:64,evidence:{},
  intent:applyFields(emptyIntent(),{meeting:true,people,...(fields.destination?{}:{discovery}),...fields})});
function run(j,respond){
  const calls=[];
  for(let pass=0;pass<68;pass++){
    const result=planMission(j);
    if(!result.step)return {...result,calls};
    const s=result.step;calls.push(s);j.budget--;
    const {tool,params:p}=s;
    let value=respond(tool,p);
    if(value===undefined){
      if(tool==='search')value=points.filter(x=>p.keywords===x.name);
      else if(tool==='screenPlaces')value={action:'choose',indices:p.places.map(x=>x.index)};
      else if(tool==='analyze')value={action:'choose',index:0,basis:'fairness'};
      else assert.fail('意外调用 '+tool);
    }
    j.evidence[s.key]={at:Date.now(),value};
  }
  assert.fail('未在预算内完成');
}
function route(params,minutes){
  return {minutes,meters:minutes*100,traffic:[],paths:[[params.origin,params.destination]],walkingMeters:500,
    transfers:['地铁'],transferCount:0,fare:5,segments:[{kind:'metro',name:'线'}],transitLabel:'地铁'};
}
test('多人检索覆盖各两人中心，合并多轮地点与来源，同一位置只算一次',()=>{
  const anchors=meetingCenters(origins);
  assert.deepEqual(anchors,meetingCenters(origins.toReversed()));
  assert.equal(anchors.length,4);
  assert.equal(meetingCenters([origins[0],origins[0]]).length,1);
  assert.ok(meetingCenters(points).length<=6);
  let passes=0;
  const result=run(job(),(t,p)=>{
    if(t==='around')return p.radius==='5000'?[places[0],places[2]]:p.location===anchors[2]?[places[0],places[1]]:[places[0]];
    if(t==='bus')return route(p,20);
    if(t==='analyze'){
      if(!passes++)return {action:'search',discovery:{...discovery,radius:5000}};
      assert.equal(p.options.length,3);
      return {action:'choose',index:2,basis:'totalMinutes'};
    }
  });
  assert.equal(result.status,'ready');
  assert.equal(result.calls.filter(s=>s.tool==='bus').length,9);
  assert.equal(result.draft.screening.found,3);
  assert.equal(result.draft.screening.centers,4);
  assert.equal(result.draft.options[2].place.name,places[2].name);
});
test('成员上限排除不合规门店，明确指定会合点与交通方式仍然生效',()=>{
  const result=run(job({people:people.map((p,n)=>n===1?{...p,limit:59}:p)}),(t,p)=>{
    if(t==='around')return places.slice(0,2);
    if(t==='bus')return route(p,p.destination===places[0].location?60:58);
    if(t==='analyze'){
      assert.ok(p.options[0].infeasible);
      assert.deepEqual(p.evaluation.baseline,[58,58,58]);
      return {action:'choose',index:1};
    }
  });
  assert.equal(result.status,'ready');assert.match(result.draft.options[0].reason,/乙.*59/);
});
test('允许错峰才复查新时刻，固定成员不被挪动，按新班次重新计算到达差',()=>{
  const j=job({destination:places[0].name,departurePolicy:'flexible',people:people.map((p,n)=>n===2?{...p,time:'17:00'}:p),date:'2026-12-27'});
  const r=run(j,(t,p)=>{
    if(t==='bus')return route(p,p.time==='17-38'?21:[22,60,25][origins.findIndex(x=>x.location===p.origin)]);
  });
  assert.equal(r.status,'ready');
  const o=r.draft.options[0];
  assert.equal(o.reports[0].minutes,21);
  assert.equal(o.reports[0].legs[0].departure,now+38*60000);
  assert.equal(o.reports[2].legs[0].departure,now);
  assert.equal(o.wait,35);
  assert.equal(r.calls.filter(s=>s.tool==='bus').length,4);
});

test('只查指定区域，点名分店必须由 Agent 核对来源，不能用另一个搜索结果代替',()=>{
  for(const index of [2,null,0]){
    const result=run(job({discovery:{...discovery,fixedArea:true},includePlaces:[places[1].name]}),(t,p)=>{
      if(t==='around')return [places[0]];
      if(t==='search'&&p.keywords===places[1].name)return [places[2],places[1]];
      if(t==='screenPlaces')return {action:'choose',indices:[0,2,1],includeIndices:[index]};
      if(t==='bus')return route(p,32);
    });
    assert.equal(result.calls.filter(c=>c.tool==='around').length,1);
    if(index===2)assert.equal(result.draft.options[0].place.name,places[1].name);
    else assert.equal(result.status,'question');
  }
});

test('拒绝让全员更慢的推荐，二次决策仍不合规时仅展示对照，明确少等人可单独比较',()=>{
  const values=[[30,45,60],[55,58,62]];
  for(const goal of ['balanced','wait']){
    const result=run(job({meetingGoal:goal}),(t,p)=>{
      if(t==='around')return places.slice(0,2);
      if(t==='bus')return route(p,values[places.findIndex(x=>x.location===p.destination)][origins.findIndex(x=>x.location===p.origin)]);
      if(t==='analyze')return {action:'choose',index:1,basis:goal==='wait'?'wait':'fairness'};
    });
    if(goal==='wait'){
      assert.equal(result.status,'ready');
      const {draft}=result;
      const o=draft.options[draft.recommendation];
      assert.equal(o.wait,7);
      const view=meetingReason(draft,o,{meetingGoal:goal,people});
      assert.match(view,/甲省 25 分钟/);
      assert.match(view,/data-route="goal-wait" aria-pressed="true"/);
    }else{
      assert.equal(result.status,'partial');
      assert.equal(result.draft.verified,false);
      assert.equal(result.calls.filter(c=>c.tool==='analyze').length,2);
      assert.ok(result.draft.evaluation.plans.every(o=>!o.chosen));
    }
  }
});

test('仅把符合成员限制的路线纳入基线，保留少步行和全组省时两套供 Agent 选择',()=>{
  const group=people.map((p,n)=>n?{...p,walkLimit:160}:{...p,transferLimit:0,fareLimit:5});
  const result=run(job({destination:places[0].name,people:group,meetingGoal:'total'}),(t,p)=>{
    if(t==='bus')return {...route(p,20),alternatives:[{...route(p,23),walkingMeters:100,transfers:['慢线']}]};
    if(t==='selectModes')return {action:'choose',picks:[['bus-2','bus-2','bus-2']]};
    if(t==='analyze'){
      assert.deepEqual(p.evaluation.baseline,[20,23,23]);
      assert.equal(p.routeVariants[0].totalMinutes,66);
      return {action:'choose',index:p.routeVariants[0].index,basis:'totalMinutes'};
    }
  });
  assert.equal(result.status,'ready');
  assert.equal(result.draft.options.length,1);
  assert.equal(result.draft.options[0].variant,'efficient');
  assert.equal(result.draft.options[0].reports[0].choiceId,'bus-1');
  assert.equal(result.draft.recommendation,0);
});

test('改为少等人后按新目标复核，Agent 若仍沿用原推荐需要重选',()=>{
  const result=run(job({meetingGoal:'wait'}),(t,p)=>{
    if(t==='around')return places.slice(0,2);
    if(t==='bus')return route(p,(p.destination===places[0].location?[38,72,38]:[75,59,55])[origins.findIndex(x=>x.location===p.origin)]);
    if(t==='analyze'){
      if(!p.validation)return {action:'choose',index:0,basis:'fairness'};
      assert.deepEqual(p.objective.indices,[1]);
      return {action:'choose',index:1,basis:'wait'};
    }
  });
  assert.equal(result.status,'ready');
  assert.equal(result.draft.recommendation,1);
  assert.equal(result.draft.options[1].wait,20);
  assert.equal(result.calls.filter(s=>s.tool==='analyze').length,2);
});

test('核查返程方向和固定出发时间，查不到末班车时不推荐',()=>{
  for(const available of [true,false]){
    const result=run(job({destination:places[0].name,people:[{...people[0],returnTime:'22:20'},people[1]],
      date:'2026-12-27',time:'17:00',deadline:'19:00',departurePolicy:'fixed'}),(t,p)=>{
      if(t==='bus'){
        if(p.origin===places[0].location){
          assert.equal(p.time,'22-20');assert.equal(p.destination,origins[0].location);
          return available?route(p,42):null;
        }
        assert.equal(p.time,'17-00');
        return route(p,30);
      }
    });
    if(available)assert.equal(result.draft.options[0].returns[0].minutes,42);
    else{
      assert.equal(result.status,'partial');
      assert.match(result.message,/返程待核实/);
      assert.equal(result.draft.evaluation,undefined);
    }
  }
});

test('出发窗口、费用未知和无障碍要求不可静默放宽，已锁定出发的成员不调整',()=>{
  for(const [fields,status] of [[{earliest:'17:15'},'conflict'],[{deadline:'17:12'},'conflict'],
    [{accessible:true},'partial'],[{fareLimit:8},'partial']]){
    const result=run(job({destination:places[0].name,people:[{...people[0],...fields},people[1]],time:'17:00'}),(t,p)=>{
      if(t==='bus')return {...route(p,20),fare:undefined};
    });
    assert.equal(result.status,status);
    assert.equal(result.draft.verified,false);
  }
});
