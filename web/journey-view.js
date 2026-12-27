import {escape as esc} from './ui.js';
import {modes} from './model.js';
import {transitLabel,lineName,segmentColor} from './transit.js';

export const journeyName=leg=>leg?.mode==='bus'?transitLabel(leg):modes[leg?.mode];
const km=m=>(m/1000).toFixed(1)+' km';
const priorities={spread:'平衡路程用时',wait:'减少到达时间差',longest:'照顾用时最长的人',totalMinutes:'兼顾全组总耗时',slack:'预留到达时间'};
const factors={balance:'平衡大家的到达时间',time:'路上用时',walk:'减少步行',transfers:'减少换乘',cost:'出行费用',preference:'个人偏好',traffic:'沿途路况',effort:'体力负担'};

export function meetingReason(draft,option){
  if(option.unknown || option.reason)return '';
  const recommended=draft.verified && draft.options[draft.recommendation]===option;
  const priority=recommended?priorities[draft.basis]||'推荐依据':'方案对比';
  const pool=draft.screening;
  const table=draft.options.map((o,n)=>{
    const best=draft.verified && n===draft.recommendation;
    return '<tr'+(best?' class="best"':'')+'><th scope="row">'+(best?'推荐 · ':'')+esc(o.place.name)+'</th>'+
      (o.unknown || o.reason?'<td colspan="3">'+esc(o.reason||'待确认')+'</td>':
      '<td>'+o.longest+'</td><td>'+o.spread+'</td><td>'+o.total+'</td>')+'</tr>';
  }).join('');
  return '<details class="meeting-reason"><summary>'+esc(priority)+' · 耗时差 '+option.spread+' 分钟</summary>'+
    '<p>最早和最晚抵达相差 '+option.wait+' 分钟，全组在途共 '+option.total+' 分钟。</p>'+
    (draft.options.length>1?'<table><caption>路线用时对比（分钟）</caption><thead><tr><th>地点</th><th>最长</th><th>差值</th><th>合计</th></tr></thead><tbody>'+table+'</tbody></table>':'')+
    (pool?'<p>高德找到 '+pool.found+' 个地点，按活动需求和查询额度选取 '+pool.compared+' 个比较路线。营业与现场接待情况需另行确认。</p>':'')+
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
  const other=report.compared?.filter(c=>c.id!==report.choiceId);
  if(other?.length){
    const delta=report.minutes-Math.min(...other.map(c=>c.minutes));
    facts.push(delta>0?'比最快方案多 '+delta+' 分钟':delta<0?'比次快方案省 '+(-delta)+' 分钟':'与最快方案用时相同');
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
