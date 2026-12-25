import {uid,modes} from './model.js';
import {routeMap} from './route-map.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock=ms=>new Date(ms+8*3600000).toISOString().slice(11,16);
const km=m=>(m/1000).toFixed(1)+' km';
const field=(name,title,value='',type='text')=>'<label>'+title+'<input type="'+type+'" name="'+name+'" value="'+esc(value)+'" maxlength="60"></label>';
const check=(name,title,on)=>'<label class="rc-toggle"><input type="checkbox" name="'+name+'" '+(on?'checked':'')+'>'+title+'</label>';
const select=(name,value)=>'<label>交通方式<select name="'+name+'">'+['car','walk','ride','bus'].map(k=>
  '<option value="'+k+'" '+(k===value?'selected':'')+'>'+modes[k]+'</option>').join('')+'</select></label>';
const action=(key,text,cls='outline')=>'<button type="button" class="'+cls+'" data-route="'+key+'">'+esc(text)+'</button>';
const badge=(text)=>'<span class="route-tag">'+esc(text)+'</span>';
const short=(s,n=18)=>s.length>n?s.slice(0,n)+'…':s;
export const presets=[
  ['城市出行','从苏州站开车到苏州中心商场，沿途找咖啡，晚半小时呢？'],
  ['朋友会合','小林从苏州站开车，小周从东方之门坐地铁，小陈从拙政园骑行，找个商圈会合，想一起吃饭。'],
  ['电车长途','从苏州站开电车去杭州东站，还有160公里续航，保留40公里，充到300公里，充电30分钟，路上想吃饭。'],
  ['步行往返','周六 14:00 从苏州站出发，17:00 前回站，步行，想逛一条老街，你来选。']
];

function personRow(p) {
  return '<div class="rc-person">'+field('name','昵称',p.name)+field('start','出发地',p.origin)+select('transport',p.mode||'walk')+field('leave','出发时间',p.time,'time')+action('remove-member','移除','quiet')+'</div>';
}
function conditions(i,open) {
  const people=i.people.length?i.people:[{name:'我'},{name:'朋友'}];
  const fields=i.meeting ?
    '<div class="rc-people">'+people.map(personRow).join('')+'</div>'+action('add-member','＋ 添加成员')+
    '<div class="rc-fields">'+field('destination','指定会合点（可选）',i.destination)+field('priority','优先照顾谁或哪项需求',i.priority)+field('limit','每人最多几分钟',i.limit,'number')+'</div>' :
    '<div class="rc-fields">'+field('origin','出发地',i.origin)+field('destination','目的地',i.destination)+select('mode',i.mode)+
    field('via','途经地点',i.via)+field('stay','经停分钟',i.stay,'number')+'</div>'+
    check('ev','纯电自驾',i.ev)+'<div class="rc-fields charge-fields" '+(i.ev?'':'hidden')+'>'+
    field('range','剩余公里',i.range,'number')+field('reserve','保留公里',i.reserve,'number')+
    field('target','充后目标公里',i.target,'number')+field('chargeMinutes','充电分钟',i.chargeMinutes,'number')+'</div>';
  return '<details class="rc-conditions" '+(open?'open':'')+'><summary>出行条件 · '+(i.meeting?'成员与会合点':'起终点与交通方式')+'</summary>'+
    '<form class="rc-config">'+fields+'<div class="rc-fields">'+field('city','优先搜索城市',i.city)+field('date','出发日期',i.date,'date')+
    field('time','计划出发',i.time,'time')+field('deadline','最晚到达',i.deadline,'time')+'</div>'+
    '<div class="rc-options">'+check('avoid','躲避拥堵',i.avoid)+check('along','沿途搜索',i.along)+check('compare','比较晚半小时',i.compare)+'</div>'+
    '<div class="rc-options">'+['餐厅','咖啡','商场','景点','老街','充电站','服务区','停车场'].map(tag=>check('tag',tag,i.interests.includes(tag))).join('')+'</div>'+
    '<button class="primary">按条件重算</button></form></details>';
}
function readConfig(form) {
  const data=new FormData(form), fields=Object.fromEntries(data);
  fields.interests=Array.from(form.querySelectorAll('[name=tag]:checked'),item=>item.parentElement.textContent);
  for(const k of ['ev','avoid','along','compare']) fields[k]=data.has(k);
  const members=[...form.querySelectorAll('.rc-person')];
  if(members.length) fields.people=members.map(row=>{
    const value=k=>row.querySelector('[name='+k+']').value;
    return {name:value('name'),origin:value('start'),mode:value('transport'),time:value('leave')};
  });
  return fields;
}
function memberRow(r,index,selected) {
  const leg=r.legs[0];
  const metrics=r.unknown ? '部分路段待核实' : km(r.meters)+' · 直线 '+km(r.straight)+' · '+(leg.suggested?'建议 ':'')+clock(leg.departure)+' → '+clock(r.arrival);
  return '<button class="rc-member '+(selected?'selected':'')+'" data-route="member-'+index+'"><span class="rc-avatar">'+esc(r.person.name.slice(0,1))+'</span><span><strong>'+
    esc(r.person.name)+' · '+esc(short(r.person.origin))+'</strong><small>'+esc(modes[r.person.mode])+' · '+metrics+'</small></span><b>'+
    (r.unknown?'待核实':r.minutes+' 分')+'</b></button>';
}
function chargeCard(c) {
  if(!c) return '';
  const stops=c.stops.map(s=>'<p><strong>'+esc(s.station.name)+'</strong><br>到站约剩 '+s.remaining.toFixed(1)+' km · '+
    (s.backup?'备用 '+esc(s.backup.name)+'，再开 '+s.backup.extra.toFixed(1)+' km':'暂无已核实的可达备用站')+'</p>').join('');
  const candidates=c.stations.map(s=>'<li>'+esc(s.station.name)+' · '+(s.km==null?'路程未知':s.km.toFixed(1)+' km · '+(s.feasible?'里程内':'超预算'))+'</li>').join('');
  return '<section class="rc-charge"><b>首段可用 '+c.budget+' km · 保留 '+c.reserve+' km</b>'+stops+
    (c.remaining!=null?'<p>预计抵达终点剩余 '+c.remaining.toFixed(1)+' km</p>':'')+
    (candidates?'<details><summary>查看充电站核验</summary><ul>'+candidates+'</ul></details>':'')+'</section>';
}
function comparison(job,option) {
  if(option.unknown) return '';
  const parts=[];
  if(job.previous?.latest) {
    const delta=Math.round((option.latest-job.previous.latest)/60000);
    parts.push('相较上一版'+(delta===0?'到达时间相近':(delta>0?'晚':'早')+Math.abs(delta)+' 分钟到达'));
  }
  if(option.detour) parts.push('经停使路程变化 '+km(option.detour.meters)+'，在途时间变化 '+option.detour.minutes+' 分钟');
  for (const c of job.draft.compare) {
    parts.push((c.forecast?'高德预测':'按当前耗时试排')+' · '+clock(c.at)+' 走，'+c.minutes+' 分钟，'+clock(c.arrival)+' 到');
  }
  return parts.map(t=>'<p class="rc-delta">'+esc(t)+'</p>').join('');
}
function explanation(detail,option,job) {
  const i=job.intent;
  if(detail.type==='member') {
    const r=option.reports[detail.index];
    return '<strong>'+esc(r.person.name)+' · '+esc(r.person.origin)+'</strong>'+
      r.legs.map(l=>'<p>'+esc(l.from.name)+' → '+esc(l.to.name)+' · '+l.minutes+' 分钟</p>'+
        (l.transfers||[]).map(t=>'<p>'+esc(t)+'</p>').join('')).join('');
  }
  if(detail.type==='road') {
    const {part,leg}=detail;
    const status=leg.forecast?'高德预测':leg.reference?'按当前耗时试排':'当前路线';
    const info=part ? [part.road,part.direction,part.status,part.meters?part.meters+' 米':''].filter(Boolean).join(' · ') : modes[leg.mode]+' · '+leg.minutes+' 分钟';
    return '<strong>'+esc(info)+'</strong><p>'+status+' · '+clock(leg.at)+' 查询 · '+esc(leg.from.name)+' → '+esc(leg.to.name)+'</p>'+
      (leg.mode==='car' ? '<p>预计经过此段时的路况'+(leg.forecast&&part?'为'+esc(part.status):'待核实')+'</p>'+
        (!i.meeting?action('later','比较晚半小时'):'')+action('avoid','试算躲避拥堵'):'');
  }
  if(detail.type==='move') return '将位置移至 '+esc(detail.location)+'？ '+action('confirm-move','确认并重算');
  const p=detail.place;
  return '<strong>'+esc(p.name)+'</strong><p>'+esc([p.city,p.address].filter(Boolean).join(' '))+'</p>'+
    (detail.type==='poi' ? '<p>现场状态待核实</p>'+action('insert',i.meeting?'设为会合点':i.via?'替换途经点':'加到途中'):'');
}

export function renderMission(root,job,revise) {
  const i=job.intent,draft=job.draft;
  let choice=draft?.recommendation,focus=null,selected,filter='全部',map;
  const expired=draft && draft.expires<=Date.now();
  const running=['running','retrying'].includes(job.status);
  root.innerHTML='<div class="rc-status"><div><small>第 '+job.rev+' 版 · '+job.completed+' 项查询</small><h3 role="status">'+esc(job.message)+'</h3></div>'+
    (running?action('cancel','取消规划'):action('refresh','刷新现况'))+'</div>'+
    (job.choices||[]).map((p,index)=>action('choose-'+index,p.name+' · '+[p.city,p.address].filter(Boolean).join(' '))).join('')+
    '<div class="rc-board"></div>'+conditions(i,job.status==='question'&&!job.choices || job.status==='partial')+
    '<details class="rc-trace"><summary>查看任务与高德查询依据</summary><p>'+esc(job.text)+'</p>'+
    (job.trace||[]).map(t=>'<div><small>'+clock(t.at)+' · '+esc(t.role)+'</small> '+esc(t.label)+' '+esc(t.error)+'</div>').join('')+'</details>'+
    '<div class="rc-secondary">'+(job.canUndo?action('undo','恢复上一版'):'')+
    (['partial','blocked'].includes(job.status)?action('retry','重试未完成的查询'):'')+action('delete','删除委托','quiet')+'</div>';
  const board=root.querySelector('.rc-board');
  const current=()=>draft.options[choice];
  const pois=()=>draft.facilities.filter(p=>(filter==='全部'||p.tag===filter)&&(focus==null||p.index==null||p.index===focus));
  function pick(d) {
    selected=d;
    if(d.type==='member' || d.type==='road') {
      focus=d.index;
      board.querySelectorAll('.rc-member').forEach((b,n)=>b.classList.toggle('selected',n===focus));
      map.update({focus,pois:choice===draft.recommendation?pois():[]});
    }
    const holder=board.querySelector('.rc-detail');
    holder.innerHTML=action('dismiss','×','rc-close')+explanation(d,current(),job);
    holder.hidden=false;
  }
  function display() {
    if(!draft) return;
    map?.destroy();
    const o=current(),recommended=choice===draft.recommendation;
    const reports=o.reports,legs=reports.flatMap(r=>r.legs),car=legs.some(l=>l.mode==='car');
    const notes=[...new Set([...draft.errors,...(recommended?draft.alerts:[])])];
    const tags=[...new Set(draft.facilities.map(p=>p.tag))];
    const timing=legs.some(l=>l.forecast)?'含高德预测':legs.some(l=>l.reference)?'按当前耗时试排':'当前路线';
    const time=i.time || (legs.length?clock(legs[0].departure):'12:00');
    const [h,m]=time.split(':').map(Number);
    board.innerHTML='<div class="rc-tabs">'+(draft.options.length>1?draft.options.map((x,n)=>action('candidate-'+n,
        (n===draft.recommendation?'推荐 · ':'')+short(x.place.name,12)+' · '+(x.longest?x.longest+' 分':'待核实'),choice===n?'selected':'')).join(''):'')+'</div>'+
      '<div class="rc-grid"><div class="rc-visual"><div class="rc-map" aria-label="可交互路线地图"></div><div class="rc-detail" hidden></div>'+
      '<div class="rc-legend">'+badge(expired?'数据已过期':timing)+(car?['畅通','缓行','拥堵','严重拥堵','未知'].map((s,n)=>'<span><b class="rc-c'+n+'"></b>'+s+'</span>').join(''):'')+
      action('straight','直线距离','quiet')+'</div>'+
      '<div class="rc-slider"><label>出发 <output>'+time+'</output><input aria-label="调整出发时间" type="range" min="0" max="1439" value="'+(h*60+m)+'"></label>'+action('now','现在')+'</div>'+
      (recommended && tags.length?'<div class="rc-pois"><b>'+(i.along?'沿途':'周边')+'</b>'+['全部',...tags].map(t=>action('filter-'+t,t,filter===t?'selected':'')).join('')+'</div><div class="rc-poi-list"></div>':'')+'</div>'+
      '<div class="rc-summary"><h2>'+esc(o.place.name)+'</h2><p class="rc-meta">'+esc(o.place.address)+' · '+(o.place.entrance?'高德入口':'地点坐标，入口待确认')+'</p>'+
      (o.unknown?'': '<div class="rc-totals"><strong>'+clock(o.latest)+'</strong> '+(i.meeting?'最晚抵达 · 相差 '+o.wait+' 分钟':'预计到达 · '+o.total+' 分钟')+'</div>')+
      reports.map((r,index)=>memberRow(r,index,index===focus)).join('')+
      (o.reason?'<p class="notice">'+esc(o.reason)+'</p>':'')+comparison(job,o)+chargeCard(o.charging)+
      notes.map(t=>'<p class="rc-hint">'+esc(t)+'</p>').join('')+
      (legs.length?'<small>高德 · '+clock(Math.min(...legs.map(l=>l.at)))+' 起查询</small>':'')+
      '<div class="shareactions">'+(expired?action('refresh','更新路线','primary'):!recommended?action('use','选择这个入口','primary'):job.status==='ready'?action('adopt','采用这份方案','primary'):'')+'</div></div></div>';
    map=routeMap(board.querySelector('.rc-map'),o,{focus,expired,pois:recommended?pois():[]},pick);
    const slider=board.querySelector('input[type=range]');
    slider.oninput=()=>board.querySelector('output').textContent=clock(Number(slider.value)*60000-8*3600000);
    slider.onchange=()=>revise({fields:{time:board.querySelector('output').textContent}});
    drawList();
  }
  function drawList() {
    const list=board.querySelector('.rc-poi-list');
    if(list) list.innerHTML=pois().map((p,n)=>action('poi-'+n,short(p.name),'quiet')).join('');
  }
  display();
  root.onchange=e=>{
    if(e.target.name==='ev') root.querySelector('.charge-fields').hidden=!e.target.checked;
  };
  root.onsubmit=e=>{e.preventDefault();revise({fields:readConfig(e.target)});};
  root.onclick=e=>{
    const btn=e.target.closest('[data-route]');
    if(!btn) return;
    const a=btn.dataset.route,idx=Number(a.split('-')[1]);
    if(a==='add-member') {
      const people=root.querySelector('.rc-people');
      if(people.children.length<6) people.insertAdjacentHTML('beforeend',personRow({}));
    } else if(a==='remove-member') {
      if(root.querySelectorAll('.rc-person').length>2) btn.closest('.rc-person').remove();
    } else if(a.startsWith('choose-')) revise({location:job.choices[idx].location});
    else if(a.startsWith('member-')) pick({type:'member',index:idx});
    else if(a.startsWith('candidate-')) {choice=idx;focus=null;display();}
    else if(a.startsWith('filter-')) {
      filter=a.slice(7);
      board.querySelectorAll('.rc-pois button').forEach(b=>b.classList.toggle('selected',b===btn));
      map.update({pois:pois()});drawList();
    } else if(a.startsWith('poi-')) pick({type:'poi',place:pois()[idx]});
    else if(a==='straight') {btn.classList.toggle('selected');map.update({straight:btn.classList.contains('selected')});}
    else if(a==='dismiss') {board.querySelector('.rc-detail').hidden=true;focus=null;map.update({focus,pois:choice===draft.recommendation?pois():[]});drawList();}
    else if(a==='use') revise({fields:{point:{...current().place,key:'destination'}}});
    else if(a==='insert') revise({fields:{point:{...selected.place,key:i.meeting?'destination':'via'}}});
    else if(a==='confirm-move') revise({fields:{point:{...selected,city:i.city||current().place.city}}});
    else if(a==='later') revise({fields:{compare:true}});
    else if(a==='avoid') revise({fields:{avoid:true}});
    else if(a==='now') revise({fields:{time:'',date:''}});
    else revise(null,a);
  };
  return ()=>{map?.destroy();root.onclick=null;root.onsubmit=null;root.onchange=null;};
}

export function missionTrip(job) {
  const i=job.intent,o=job.draft.options[job.draft.recommendation];
  const id='plan-'+job.id;
  const nodes=[];
  const node=(p,kind,when,mode,note='')=>{
    const [lng,lat]=p.location.split(',').map(Number);
    return {id:uid(),name:p.name,kind,time:clock(when),mode,lng,lat,note};
  };
  const report=o.reports[0];
  if(!i.meeting) {
    nodes.push(node(report.legs[0].from,'start',report.legs[0].departure,i.mode));
    for(const l of report.legs.slice(0,-1)) {
      const charge=o.charging?.stops.find(s=>s.station.location===l.to.location);
      nodes.push(node(l.to,charge?'charge':'spot',l.departure+l.minutes*60000,i.mode,charge?'到站预计剩余 '+charge.remaining.toFixed(1)+' km · 空枪待核实':'计划停留 '+(i.stay||30)+' 分钟'));
    }
  }
  nodes.push(node(o.place,'end',o.latest,report.person.mode,i.meeting?'共同会合点':'预计到达'));
  const members=i.meeting ? o.reports.map(r=>({name:r.person.name,mode:r.person.mode,from:r.person.origin,minutes:r.minutes})) : [];
  return {id,title:(i.meeting?'会合 · ':i.origin+' → ')+o.place.name,area:o.place.city,request:job.text,mode:report.person.mode,
    ev:!!i.ev,plannerRev:job.rev,members,days:[{id:uid(),title:i.date || '行程',nodes}]};
}
