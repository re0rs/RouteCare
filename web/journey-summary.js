import {escape as esc} from './ui.js';
import {journeyName} from './journey-view.js';

const facilities={1:'人行横道',3:'地下通道',4:'过街天桥',5:'地铁通道',6:'公园',7:'广场',8:'扶梯',9:'直梯',
  10:'索道',11:'空中通道',12:'建筑物通道',13:'行人通道',14:'游船',15:'观光车',16:'滑道',18:'扩路',
  19:'道路附属连接线',20:'阶梯',21:'斜坡',22:'桥',23:'隧道',30:'轮渡'};
const goals={balanced:'综合推荐',fastest:'更快到达',shortWalks:'缩短连续步行',lessWalking:'少走路',transfers:'少换乘'};
const duration=s=>s>=60?Math.floor(s/60)+' 分'+(s%60?' '+Math.round(s%60)+' 秒':'钟'):s+' 秒';

export function journeyTab(draft,n){
  const o=draft.options[n],j=o.journey,legs=o.reports[0].legs;
  const pool=draft.options;
  if(!j||o.candidate)return '';
  const label=legs.length===1?journeyName(legs[0]):'方案 '+(n+1);
  const recommended=draft.recommendation===n&&(draft.verified||j.automatic);
  let title=recommended?'推荐 · '+label:label;
  if(!recommended&&pool.every(x=>x.journey)&&!o.reason){
    if(pool.every(x=>x.total>=o.total)&&pool.some(x=>x.total>o.total))title='最快到达';
    else if(j.walkDistanceKnown&&pool.every(x=>x.journey.walkingMeters>=j.walkingMeters)&&
      pool.some(x=>x.journey.walkingMeters>j.walkingMeters))title='少步行';
  }
  return title+' · '+(o.total!=null?o.total+' 分':'待核实');
}
function comparison(draft,o){
  const pool=draft.options.filter(x=>x!==o&&x.journey&&!x.reason&&!x.unknown&&!x.candidate);
  if(!pool.length||o.candidate)return '';
  const best=draft.options[draft.recommendation];
  const byTime=(a,b)=>a.total-b.total;
  const fastest=pool.toSorted(byTime)[0];
  const less=pool.filter(x=>x.journey.walkDistanceKnown).sort((a,b)=>a.journey.walkingMeters-b.journey.walkingMeters||byTime(a,b))[0];
  const other=o!==best?best:fastest.total<o.total?fastest:less||fastest;
  if(!other?.journey||other.reason)return '';
  const delta=o.total-other.total,distance=o.journey.walkingMeters-other.journey.walkingMeters;
  const parts=[];
  if(distance&&o.journey.walkDistanceKnown&&other.journey.walkDistanceKnown)parts.push((distance<0?'少走 ':'多走 ')+Math.abs(distance)+' 米');
  else if(o.journey.transfersKnown&&other.journey.transfersKnown&&o.journey.transferCount!==other.journey.transferCount){
    const changes=o.journey.transferCount-other.journey.transferCount;
    parts.push((changes>0?'多换乘 ':'少换乘 ')+Math.abs(changes)+' 次');
  }
  if(delta)parts.push((delta>0?'多用 ':'节省 ')+Math.abs(delta)+' 分钟');
  if(!parts.length)return '';
  const index=draft.options.indexOf(other);
  const name=other===best?'推荐方案':other.total<o.total&&other.total===fastest.total?'最快方案':
    other===less&&distance>0?'少步行方案':other.total+' 分钟方案';
  return '<p class="journey-trade">比<button type="button" data-route="candidate-'+index+'">'+name+'</button>'+parts.join('，')+'。</p>';
}
function weatherText(w){
  const value=w.date?[w.date.slice(5),'白天 '+(w.dayweather||'未知')+' '+(w.daytemp??'—')+'℃',
    '夜间 '+(w.nightweather||'未知')+' '+(w.nighttemp??'—')+'℃']:[w.weather,(w.temperature??'—')+'℃',w.wind?'风力 '+w.wind+' 级':''];
  return '<p>'+esc([w.city,...value,w.reporttime?w.reporttime.slice(5,16)+' 发布':''].filter(Boolean).join(' · '))+'</p>';
}
export function journeySummary(draft,option,intent,expired){
  const j=option.journey,p=intent.journey||{},legs=option.reports[0].legs;
  const adjustable=!intent.meeting&&!intent.ev&&!intent.roundTrip&&!option.candidate&&legs.some(l=>l.mode==='bus');
  if(!j&&!adjustable)return '';
  const controls=adjustable?'<div class="journey-goals" role="group" aria-label="路线偏好">'+Object.entries(goals).map(([key,name])=>
    '<button type="button" data-route="journey-'+key+'" aria-pressed="'+((p.goal||'balanced')===key)+'">'+name+'</button>').join('')+'</div>':'';
  if(!j)return '<details class="journey-info"><summary>调整步行与换乘偏好</summary>'+controls+'</details>';
  const showWalk=legs.some(l=>l.mode==='bus'||l.mode==='walk');
  const line=showWalk?[j.walkDistanceKnown?'步行 '+j.walkingMeters+' 米':'步行距离待确认',
    j.walkTimeKnown?'最长连续 '+duration(j.maxWalkSeconds):'连续步行时间待确认'].join(' · '):'';
  const weather=j.weather?.length&&!expired?j.weather.map(weatherText).join(''):j.weather?'<p>区域天气待更新</p>':'';
  const features=j.features.map((f,index)=>{
    const text=esc('第 '+f.leg+' 程 · '+(facilities[f.type]||'其他道路设施')+(f.road?' · '+f.road:''));
    return f.location?'<button type="button" data-route="facility-'+index+'">'+text+'</button>':'<span>'+text+'</span>';
  }).join('');
  const major=legs.some(l=>l.strategies?.some(s=>s==='37'||s==='44'));
  const tips=(major?'<p class="journey-note">高德大路优先策略返回的路线</p>':'')+
    (j.reordered?'<p class="journey-note">已按授权调整途经顺序，停留时间随地点保留</p>':'')+
    j.notices.map(s=>'<p class="journey-note">'+esc(s)+'</p>').join('');
  const info=(showWalk&&j.walkTimeKnown&&j.maxWalkLeg?
    '<p>全程步行 '+duration(j.walkSeconds)+'，最长一段在第 '+j.maxWalkLeg+' 程结束。</p>':'')+
    weather+(features?'<div class="journey-features">'+features+'</div>':'')+
    (j.truncated?'<p>查询或组合数量已达上限，仅比较本轮保留的路线。</p>':'')+controls;
  return '<section class="journey-stats">'+(option.reason?'':(line?'<strong>'+esc(line)+'</strong>':'')+comparison(draft,option))+
    tips+(info?'<details class="journey-info"><summary>查看依据'+(adjustable?'与调整偏好':'')+'</summary>'+info+'</details>':'')+'</section>';
}
export function featureTitle(type){
  return facilities[type]||'步行设施';
}
