import {escape as esc} from './ui.js';
import {modes} from './model.js';
import {transitLabel,lineName,segmentColor} from './transit.js';

export const journeyName=leg=>leg?.mode==='bus'?transitLabel(leg):modes[leg?.mode];
const km=m=>(m/1000).toFixed(1)+' km';
const priorities={fairness:'兼顾用时与公平',spread:'平衡路程用时',wait:'减少到达时间差',longest:'照顾用时最长的人',totalMinutes:'兼顾全组总耗时',slack:'预留到达时间'};
const factors={balance:'平衡大家的到达时间',time:'路上用时',walk:'减少步行',transfers:'减少换乘',cost:'出行费用',preference:'个人偏好',traffic:'沿途路况',effort:'体力负担'};

function goalControls(intent){
  const goals={balanced:'兼顾公平',total:'全组省时',longest:'缩短最长用时',wait:'少等人',spread:'用时接近'};
  const current=intent.meetingGoal||'balanced';
  const flexible=intent.departurePolicy==='flexible';
  const toggle=!intent.time&&!intent.deadline&&intent.people?.some(p=>!p.time);
  return '<div class="meeting-goals" role="group" aria-label="调整会合偏好">'+Object.entries(goals).map(([goal,title])=>
    '<button type="button" data-route="goal-'+goal+'" aria-pressed="'+(goal===current)+'">'+title+'</button>').join('')+
    (toggle?'<button type="button" data-route="stagger" aria-pressed="'+flexible+'">允许错峰</button>':'')+'</div>';
}

function comparison(draft,option){
  const peer=draft.options[option.compareWith];
  if(!peer||!option.fairness||!peer.fairness)return '';
  const changes=option.reports.map((r,n)=>({name:r.person.name,delta:r.minutes-peer.reports[n].minutes}));
  const parts=changes.filter(c=>c.delta).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta))
    .map(c=>c.name+(c.delta>0?'省 ':'多花 ')+Math.abs(c.delta)+' 分钟');
  return '<p class="meeting-trade">换到 <button type="button" data-route="candidate-'+option.compareWith+'">'+
    esc(peer.place.name)+'</button>，'+esc(parts.join('，')||'每个人用时相同')+'。</p>';
}

function coverage(pool){
  if(!pool)return '';
  const omitted=pool.audit?.filter(row=>row.status!=='compared')||[];
  return '<p>'+(pool.centers?'搜索 '+pool.centers+' 个区域，':'')+'高德找到 '+pool.found+' 个地点，选取 '+pool.compared+' 个比较路线。'+
    (pool.uncovered?'其中 '+pool.uncovered+' 个区域没有地点进入比较。':'')+'营业与现场接待情况需另行确认。</p>'+
    (omitted.length?'<details class="meeting-omitted"><summary>查看未算路的 '+omitted.length+' 个地点</summary>'+
      omitted.map(row=>'<p>'+esc(row.name)+' · '+(row.status==='budget'?'查询额度有限':'活动筛选未入选')+'</p>').join('')+'</details>':'');
}

export function meetingReason(draft,option,intent={}){
  if(option.unknown || option.reason)return '<p class="notice">'+esc(option.reason||'到达时间待确认')+'</p>';
  const recommended=draft.verified && draft.options[draft.recommendation]===option;
  const priority=recommended?priorities[draft.basis]||factors[draft.basis]||'推荐依据':'方案对比';
  const pool=draft.screening;
  const fair=draft.evaluation?.comparable && option.fairness;
  const metric=recommended&&({wait:'首末到达差 '+option.wait,spread:'耗时差 '+option.spread,
    longest:'最长 '+option.longest,totalMinutes:'合计 '+option.total})[draft.basis];
  const heading=fair?priority+' · '+(metric||'最大额外用时 '+fair.maxExtra)+' 分钟':
    (draft.evaluation?'本轮仅一处可行':priority)+' · 耗时差 '+option.spread+' 分钟';
  const table=draft.options.map((o,n)=>{
    const best=draft.verified && n===draft.recommendation;
    return '<tr'+(best?' class="best"':'')+'><th scope="row"><button type="button" data-route="candidate-'+n+'">'+(best?'推荐 · ':'')+esc(o.place.name)+'</button></th>'+
      (o.unknown || o.reason?'<td colspan="3">'+esc(o.reason||'待确认')+'</td>':
      '<td>'+o.longest+'</td><td>'+(fair?o.fairness.maxExtra:o.spread)+'</td><td>'+o.total+'</td>')+'</tr>';
  }).join('');
  return (fair?comparison(draft,option):'')+'<details class="meeting-reason"><summary>'+esc(heading)+'</summary>'+
    (fair?'<p>与本轮各自最快的可行路线相比，'+option.reports.map((r,n)=>esc(r.person.name)+
      (fair.extra[n]?'多花 '+fair.extra[n]+' 分钟':'用时最短')).join('，')+'。</p>':'')+
    '<p>全组在途共 '+option.total+' 分钟，个人耗时相差 '+option.spread+' 分钟，最早到的人预计等 '+option.wait+' 分钟。</p>'+
    (option.returns||[]).map(r=>'<p>'+esc(r.name+' '+r.time+' 返程 · '+(r.transitLabel||modes[r.mode]))+'约 '+r.minutes+' 分钟'+(r.reference?'（按当前耗时试排）':'')+'</p>').join('')+
    (draft.options.length>1?'<table><caption>路线用时对比（分钟）</caption><thead><tr><th>地点</th><th>最长</th><th>'+(fair?'最多额外':'差值')+'</th><th>合计</th></tr></thead><tbody>'+table+'</tbody></table>':'')+
    (draft.evaluation?goalControls(intent):'')+
    coverage(pool)+
    '</details>';
}

function transitMetrics(leg){
  const transfers=leg.transferCount??(leg.transfers?.length?leg.transfers.length-1:null);
  return [transfers!=null?(transfers?'换乘 '+transfers+' 次':'直达'):'',
    leg.walkingMeters!=null?'步行 '+leg.walkingMeters+' 米':'',leg.fare!=null?'约 ¥'+leg.fare:'费用未知'].filter(Boolean);
}

export function segmentInfo(s){
  const stops=[s.from?.name,s.to?.name].filter(Boolean).join(' → ');
  const summary=[stops,s.meters!=null?(s.meters<1000?s.meters+' 米':km(s.meters)):'',s.minutes?s.minutes+' 分钟':''].filter(Boolean);
  return '<span class="vehicle-line" style="--route-color:'+segmentColor(s)+'">'+esc(lineName(s))+
    (s.kind==='metro'&&!s.color?'（示意色）':'')+'</span>'+(summary.length?'<small>'+esc(summary.join(' · '))+'</small>':'');
}

export function transitDetail(leg){
  if(leg.mode!=='bus')return '';
  const list=leg.segments?.length?leg.segments.map(s=>'<li>'+segmentInfo(s)+'</li>').join(''):
    (leg.transfers||[]).map(t=>'<li>'+esc(t)+'</li>').join('');
  return '<p>'+esc([journeyName(leg),...transitMetrics(leg)].join(' · '))+'</p><ol class="transit-steps">'+list+'</ol>';
}

export function memberReason(report,option){
  if(report.unknown)return '';
  const chosen=report.legs[0],reason=factors[report.basis];
  if(!chosen || option.reports.length<2)return '';
  const wait=option.latest!=null?Math.round((option.latest-report.arrival)/60000):null;
  const facts=[reason?'优先考虑'+reason:report.person.transitOnly?'符合指定乘车限制':'',
    wait==null?'':wait?'预计等候 '+wait+' 分钟':'抵达时大家已到齐'];
  if(report.originalDeparture!=null)facts.push('错峰晚出发 '+Math.round((chosen.departure-report.originalDeparture)/60000)+' 分钟，'+(chosen.reference?'按当前耗时试排':'已复查路线'));
  const other=report.compared?.filter(c=>c.id!==report.choiceId);
  if(other?.length){
    const fastest=other.reduce((a,b)=>a.minutes<=b.minutes?a:b);
    const delta=report.minutes-fastest.minutes;
    facts.push(delta>0?'比最快方案多 '+delta+' 分钟':delta<0?'比次快方案省 '+(-delta)+' 分钟':'与最快方案用时相同');
    if(delta>0&&chosen.mode==='bus'&&fastest.mode==='bus'){
      for(const [key,label,unit] of [['walkingMeters','少走','米'],['transferCount','少换乘','次'],['fare','票价少','元']]){
        if(chosen[key]!=null&&fastest[key]>chosen[key])facts.push(label+' '+Number((fastest[key]-chosen[key]).toFixed(2))+' '+unit);
      }
    }
  }
  return '<p class="member-reason">'+esc(facts.filter(Boolean).join(' · '))+'</p>';
}

export function modeComparison(report){
  if(!report.compared?.length)return '';
  return '<div class="mode-comparison"><h3>已比较 '+report.compared.length+' 条路线</h3>'+report.compared.map(c=>{
    const selected=report.choiceId?c.id===report.choiceId:c.mode===report.person.mode;
    const timing=c.forecast?'预测':c.reference?'按当前耗时试排':c.mode==='bus'?'按时段查询':'';
    const detail=[c.departure.slice(11)+' 出发',timing,...(c.congestion||[]),c.tolls!=null?'过路费约 ¥'+c.tolls:'',
      ...(c.mode==='bus'?transitMetrics(c):[])].filter(Boolean);
    return '<div class="'+(selected?'chosen':'')+'"><span>'+(selected?'已选 · ':'')+esc(journeyName(c))+'</span>'+
      '<span>'+km(c.meters)+' · '+c.minutes+' 分钟</span><small>'+esc(detail.join(' · '))+'</small>'+
      (c.transfers?.length?'<small>'+esc(c.transfers.join('，'))+'</small>':'')+'</div>';
  }).join('')+'</div>';
}
