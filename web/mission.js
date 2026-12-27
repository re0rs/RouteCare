import {uid,modes} from './model.js';
import {memberColors,routeCoordinates} from './route-scene.js';
import {legColors,travelLabels} from './itinerary.js';
import {showPlaces} from './place-results.js';
import {journeyName,meetingReason,memberReason,modeComparison,segmentInfo,transitDetail} from './journey-view.js';
import {lineName,segmentColor} from './transit.js';
import {featureTitle,journeySummary,journeyTab} from './journey-summary.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock=ms=>new Date(ms+8*3600000).toISOString().slice(11,16);
const km=m=>(m/1000).toFixed(1)+' km';
const field=(name,title,value='',type='text')=>'<label>'+title+'<input type="'+type+'" name="'+name+'" value="'+esc(value)+'" maxlength="60"></label>';
const check=(name,title,on)=>'<label class="rc-toggle"><input type="checkbox" name="'+name+'" '+(on?'checked':'')+'>'+title+'</label>';
const select=(name,value)=>'<label>交通方式<select name="'+name+'">'+Object.entries(travelLabels).map(([k,label])=>
  '<option value="'+k+'" '+(k===value?'selected':'')+'>'+label+'</option>').join('')+'</select></label>';
const action=(key,text,cls='outline')=>'<button type="button" class="'+cls+'" data-route="'+esc(key)+'">'+esc(text)+'</button>';
const badge=(text)=>'<span class="route-tag">'+esc(text)+'</span>';
const short=(s,n=18)=>s.length>n?s.slice(0,n)+'…':s;
function timeSlider(time) {
  const [h,m]=time.split(':').map(Number);
  return '<div class="rc-slider"><label>出发 <output>'+time+'</output><input aria-label="调整出发时间" type="range" min="0" max="1439" value="'+(h*60+m)+'"></label>'+action('now','现在')+'</div>';
}
function chargeFields(p) {
  return '<div class="rc-fields charge-fields" '+(p.ev?'':'hidden')+'>'+
    field('range','剩余公里',p.range,'number')+field('reserve','保留公里',p.reserve,'number')+
    field('target','充后目标公里',p.target,'number')+field('chargeMinutes','充电分钟',p.chargeMinutes,'number')+'</div>';
}
function personRow(p,index='') {
  return '<div class="rc-person" data-original="'+index+'">'+field('name','昵称',p.name)+
    '<label>出发地<input name="start" maxlength="60" required placeholder="输入地点或地址" value="'+esc(p.origin)+'"></label>'+
    action('remove-member','移除','quiet')+'</div>';
}
export function meetingForm(people=[],fresh=false){
  const rows=people.length?people:[{name:'我'},{name:'朋友'}];
  return '<form class="rc-config meeting-form"><p class="meeting-note">按路程和时段推荐会合点与出行方式。</p>'+
    '<div class="rc-people">'+rows.map(personRow).join('')+'</div>'+action('add-member','＋ 添加成员')+
    '<button class="primary">'+(fresh?'规划会合路线':'重新规划会合')+'</button></form>';
}
export function editMembers(e){
  const btn=e.target.closest('[data-route]');
  const group=btn?.closest('.meeting-form')?.querySelector('.rc-people');
  if(!group)return;
  if(btn.dataset.route==='add-member' && group.children.length<6){
    group.insertAdjacentHTML('beforeend',personRow({}));
    group.lastElementChild.querySelector('input').focus();
  }else if(btn.dataset.route==='remove-member' && group.children.length>2)btn.closest('.rc-person').remove();
}
export function conditions(i,open) {
  if(i.nearby || i.workflow==='nearby' || i.workflow==='charge')return '';
  if(i.meeting)return '<details class="rc-conditions" '+(open?'open':'')+'><summary>成员与出发地</summary>'+meetingForm(i.people)+'</details>';
  if(i.waypoints?.length || i.legModes)return '';
  const stops='<div class="rc-fields">'+field('origin','出发地',i.origin)+field('destination','目的地',i.destination)+
    select('mode',i.mode)+field('via','途经地点',i.via)+field('stay','经停分钟',i.stay,'number')+'</div>'+check('ev','纯电自驾',i.ev);
  const options='<div class="rc-fields">'+field('city','优先搜索城市',i.city)+field('date','出发日期',i.date,'date')+
    field('time','计划出发',i.time,'time')+field('deadline','最晚到达',i.deadline,'time')+'</div>'+
    '<div class="rc-options">'+check('avoid','躲避拥堵',i.avoid)+check('along','沿途搜索',i.along)+field('compareMinutes','对比出发偏移（分钟）',i.compareMinutes,'number')+'</div>'+
    '<div class="rc-options">'+field('tags','搜索设施（逗号分隔）',i.interests.join('，'))+'</div>';
  const energy=i.ev && i.workflow==='ev';
  const title=energy?'续航与补能': '出行条件 · 起终点与交通方式';
  const fields=energy?chargeFields(i)+'<details '+(!i.origin||!i.destination?'open':'')+'><summary>'+esc(i.origin||'出发地')+' → '+
    esc(i.destination||'目的地')+'</summary>'+stops+options+'</details>':stops+chargeFields(i)+options;
  return '<details class="rc-conditions" '+(open?'open':'')+'><summary>'+title+'</summary>'+
    '<form class="rc-config">'+fields+'<button class="primary">按条件重算</button></form></details>';
}
export function readConfig(form,original=[]) {
  if(form.classList.contains('meeting-form')){
    const people=[...form.querySelectorAll('.rc-person')].map((row,n)=>{
      const previous=original[row.dataset.original];
      return {...previous,name:row.querySelector('[name=name]').value.trim()||'成员'+(n+1),
        origin:row.querySelector('[name=start]').value.trim()};
    });
    return {meeting:true,people};
  }
  const data=new FormData(form), fields=Object.fromEntries(data);
  fields.interests=String(data.get('tags')||'').split(/[，,]/).map(t=>t.trim()).filter(Boolean);
  for(const k of ['ev','avoid','along']) fields[k]=data.has(k);
  return fields;
}
function memberRow(r,index,selected) {
  const leg=r.legs[0];
  const metrics=r.unknown ? '部分路段待核实' : (leg.mode==='bus'?'':km(r.meters)+(r.automatic?'':' · 直线 '+km(r.straight))+' · ')+(leg.suggested?'建议 ':'')+
    '<span class="member-time">'+clock(leg.departure)+'–'+clock(r.arrival)+'</span>';
  const label=journeyName(leg)||modes[r.person.mode];
  return '<button class="rc-member '+(selected?'selected':'')+'" data-route="member-'+index+'"><span class="rc-avatar" style="background:'+memberColors[index]+'">'+esc(r.person.name.slice(0,1))+'</span><span><strong>'+
    esc(r.person.name)+' · '+esc(short(r.person.origin))+'</strong><small>'+(r.automatic?'推荐':'')+esc(label||'方式待确认')+' · '+metrics+'</small></span><b>'+
    (r.unknown?'待核实':r.minutes+' 分')+'</b></button>';
}
function transitLegend(legs){
  const items=new Map();
  for(const l of legs)for(const s of l.segments||[]){
    const label=s.kind==='bus'?'公交':s.kind==='walk'?'步行接驳':lineName(s)+(s.kind==='metro'&&!s.color?'（示意色）':'');
    items.set(label,'<span class="vehicle-line" style="--route-color:'+segmentColor(s)+'">'+esc(label)+'</span>');
  }
  return [...items.values()].join('');
}
function chargeCard(c) {
  if(!c) return '';
  const stops=c.stops.map(s=>'<p><strong>'+esc(s.station.name)+'</strong><br>到站约剩 '+s.remaining.toFixed(1)+' km · '+
    (s.backup?'备用 '+esc(s.backup.name)+'，再开 '+s.backup.extra.toFixed(1)+' km':'暂无已核实的可达备用站')+'</p>'+
    (s.rejectedBackups || []).map(b=>'<p>从首选到 '+esc(b.name)+' 还需 '+b.extra.toFixed(1)+' km，累计 '+b.total.toFixed(1)+' km，超出本段预算 '+(b.total-b.budget).toFixed(1)+' km</p>').join('')).join('');
  const candidates=c.stations.map(s=>'<li>'+esc(s.from)+' → '+esc(s.station.name)+' · '+(s.km==null?'路程未知':s.km.toFixed(1)+' km · '+(s.feasible?'里程内':s.over>0?'超预算 '+s.over.toFixed(1)+' km':'待核实'))+'</li>').join('');
  return '<section class="rc-charge"><b>首段可用 '+c.budget+' km · 保留 '+c.reserve+' km</b>'+stops+
    (c.remaining!=null?'<p>预计抵达终点剩余 '+c.remaining.toFixed(1)+' km</p>':'')+
    '<p>实时空枪未知 · 到站前需核对开放时间与接口</p>'+
    (c.issue?'<p>'+esc(c.issue)+'</p>':'')+
    (candidates?'<details><summary>查看充电站核验</summary><ul>'+candidates+'</ul></details>':'')+'</section>';
}
function comparison(job,option,original) {
  if(option.unknown) return '';
  const parts=[];
  if(job.previous?.latest) {
    const delta=Math.round((option.latest-job.previous.latest)/60000);
    parts.push('相较上一版'+(delta===0?'到达时间相近':(delta>0?'晚':'早')+Math.abs(delta)+' 分钟到达'));
  }
  if(option.detour) parts.push('经停使路程变化 '+km(option.detour.meters)+'，在途时间变化 '+option.detour.minutes+' 分钟');
  if(original) for (const c of job.draft.compare) {
    if(c.unknown) {parts.push('对比时段的路线待核实');continue;}
    let text=(c.forecast?'高德预测':'按当前耗时试排')+' · '+clock(c.at)+' 走，'+c.minutes+' 分钟，'+clock(c.arrival)+' 到';
    if(c.travelDelta!=null) {
      text+='。与原时刻相比，'+(c.travelDelta?'路上'+(c.travelDelta<0?'少花 ':'多花 ')+Math.abs(c.travelDelta)+' 分钟':'在途耗时相同')+
        (c.arrivalDelta?'，到达'+(c.arrivalDelta>0?'晚 ':'早 ')+Math.abs(c.arrivalDelta)+' 分钟':'，到达时刻相同');
      if(c.option.slack!=null) text+=c.option.slack<0?'，超时 '+(-c.option.slack)+' 分钟':'，距时限还有 '+c.option.slack+' 分钟';
      if(c.samePath===false) text+='。两个时刻的路线折线不同';
    }
    parts.push(text);
  }
  return parts.map(t=>'<p class="rc-delta">'+esc(t)+'</p>').join('');
}
function roadList(reports,expired) {
  const rows=reports.flatMap((r,index)=>r.legs.flatMap((leg,l)=>leg.mode==='car' ?
    (expired || !leg.traffic.length ? [action('road-'+index+'-'+l,r.person.name+' · '+leg.from.name+' → '+leg.to.name+' · 分段状态待核实','quiet')] :
      leg.traffic.map((p,n)=>action('road-'+index+'-'+l+'-'+n,r.person.name+' · '+[p.road,p.direction,p.status].filter(Boolean).join(' · '),'quiet'))) : []));
  return rows.length?'<details class="rc-road-list"><summary>逐段路况与经过时段</summary>'+rows.join('')+'</details>':'';
}
function itinerary(option){
  const legs=option.reports[0].legs;
  const stops=option.stops;
  const stay=stops.reduce((sum,s)=>sum+(s.stay||0),0);
  return '<section class="route-order" aria-label="行程顺序"><header><strong>共 '+(stops.length-1)+' 程'+
    (stay?' · 停留 '+stay+' 分钟':'')+'</strong>'+action('edit-route','编辑路线','quiet')+'</header>'+
    stops.map(({place,stay},n)=>{
      const last=n===stops.length-1,leg=legs[n-1];
      const color=n===0?'#108557':last?'#cf3f36':legColors[n-1];
      const caption=n===0?'起':last?'终':String(n);
      const label='<button class="order-place" data-route="stop-'+n+'"><b style="background:'+color+'">'+caption+
        '</b><span>'+esc(place.name)+'</span>'+(stay?'<small>停留 '+stay+' 分钟</small>':'')+'</button>';
      if(!n)return label;
      const title='第 '+n+' 程';
      const subtitle=leg?[clock(leg.departure)+' → '+clock(leg.departure+leg.minutes*60000),km(leg.meters),
        leg.reference?'按当前耗时试排':leg.forecast?'高德预测':''].filter(Boolean).join(' · '):'';
      return '<button data-route="segment-'+(n-1)+'" class="order-leg" style="--leg:'+legColors[n-1]+'" '+
        (leg?'aria-pressed="false"':'disabled')+'><span>'+title+' · '+(leg?(leg.compared?'推荐':'')+esc(journeyName(leg)):
        option.missing?.index===n-1?'暂无路线':'待规划')+'</span>'+(leg?'<strong>'+leg.minutes+' 分钟</strong><small>'+subtitle+'</small>':'')+'</button>'+label;
    }).join('')+'</section>';
}
function explanation(detail,option,job) {
  const i=job.intent;
  if(detail.feature)return '<strong>'+esc(detail.place.name)+'</strong><p>第 '+detail.feature.leg+' 程 · '+
    esc(detail.feature.road||detail.leg.from.name+' → '+detail.leg.to.name)+'</p><p>高德步行导航记录的道路类型，现场通行情况待确认。</p>';
  if(detail.type==='member') {
    const r=option.reports[detail.index];
    return '<strong>'+esc(r.person.name)+' · '+esc(r.person.origin)+'</strong>'+
      memberReason(r,option)+
      r.legs.map(l=>'<p>'+esc(l.from.name)+' → '+esc(l.to.name)+' · '+km(l.meters)+' · '+l.minutes+' 分钟</p>'+
        transitDetail(l)).join('')+modeComparison(r);
  }
  if(detail.type==='road') {
    const {part,leg}=detail;
    const expired=Date.now()>=job.draft.expires;
    const status=expired?'数据已过期':leg.forecast?'高德预测':leg.reference?'按当前耗时试排':'当前路线';
    const window=part?.window;
    const enter=window ? leg.departure+window[0]*1000 : leg.departure;
    const exit=window ? leg.departure+window[1]*1000 : leg.departure+leg.minutes*60000;
    if(detail.segment){
      const who=option.reports[detail.index]?.person.name;
      const title=detail.place?detail.label+' · '+detail.place.name:journeyName(leg);
      return '<strong>'+esc(title)+'</strong>'+(detail.lines?'<p>'+esc(detail.lines)+'</p>':'')+
        '<div class="transit-section">'+segmentInfo(detail.segment)+'</div><p>'+esc(who)+' · 全程 '+leg.minutes+' 分钟 · '+status+'</p>'+
        action('member-'+detail.index,'查看完整路线');
    }
    const info=part ? [part.road,part.direction,expired?'状态待更新':part.status,part.meters?part.meters+' 米':''].filter(Boolean).join(' · ') : journeyName(leg)+' · '+leg.minutes+' 分钟';
    return '<strong>'+(option.ordered?'第 '+leg.order+' 程 · ':'')+esc(info)+'</strong><p>'+status+' · '+clock(leg.at)+' 查询 · '+esc(leg.from.name)+' → '+esc(leg.to.name)+'</p>'+
      (!part?transitDetail(leg)+modeComparison({person:{mode:leg.mode},compared:leg.compared}):'')+
      (leg.mode==='car' ? '<p>'+esc(option.reports[detail.index]?.person.name || '同行成员')+' · '+(window?'预计经过':'本程预计')+' '+clock(enter)+'–'+clock(exit)+
        (window?'':'，分段时刻待核实')+'。'+(leg.forecast&&part&&!expired?'对应 '+clock(leg.forecastAt ?? leg.departure)+' 出发的预测为'+esc(part.status):'届时路况待核实')+'</p>'+
        (!i.meeting?action('later','比较晚半小时'):'')+action('avoid','试算躲避拥堵'):'');
  }
  if(detail.type==='move') return '将位置移至 '+esc(detail.location)+'？ '+action('confirm-move','确认并重算');
  const p=detail.place;
  return '<strong>'+(detail.label?esc(detail.label)+' · ':'')+esc(p.name)+'</strong><p>'+esc([p.city,p.address].filter(Boolean).join(' '))+'</p>'+
    (detail.leg?'<p>'+clock(detail.leg.departure+detail.leg.minutes*60000)+' 到达'+(detail.stay?' · 停留 '+detail.stay+' 分钟':'')+'</p>':'')+
    (detail.type==='poi' ? '<p>现场状态待核实</p>'+action('insert',i.meeting?'设为会合点':i.via?'替换途经点':'加到途中'):'');
}

export function renderMission(root,job,revise,{present,reference,browse,reveal,glance}) {
  const i=job.intent,draft=job.draft;
  let choice=draft?.recommendation,late=false,focus=null,selected,filter='全部',map;
  const expired=draft && draft.expires<=Date.now();
  const running=['running','retrying'].includes(job.status);
  const lastUser=job.history?.findLast(m=>m.role==='user')?.text || job.text;
  const history=job.direct?[]:job.history?.slice(0,-2)||[];
  root.innerHTML=(history.length?'<details class="dialogue"><summary>之前的对话</summary>'+history.map(m=>'<p class="'+m.role+'">'+esc(m.text)+'</p>').join('')+'</details>':'')+
    (job.direct && draft?'':'<p class="user">'+esc(lastUser)+'</p>')+'<div class="rc-status'+(running?' working':'')+'"><h3 role="status">'+esc(job.message)+'</h3>'+
    (running?action('cancel','取消规划'):job.status==='cancelled'?'':action('refresh','刷新现况'))+'</div>'+
    (job.choices||[]).map((p,index)=>action('choose-'+index,(index+1)+' · '+p.name+' · '+[p.city,p.address].filter(Boolean).join(' '))).join('')+
    '<div class="rc-board"></div>'+(!running && !draft && (i.waypoints?.length||job.direct && i.mode==='auto')?action('edit-route','编辑路线'):'')+
    (job.status==='cancelled'||running?'':conditions(i,job.status==='question'&&!job.choices || job.status==='partial'||!!(draft&&i.workflow)))+
    '<details class="rc-trace"><summary>查看任务与高德查询依据</summary><p>'+esc(job.text)+'</p>'+
    '<p>第 '+job.rev+' 版 · '+job.completed+' 项查询</p>'+
    (job.trace||[]).map(t=>'<div><small>'+(t.rev?'第 '+t.rev+' 版 · ':'')+clock(t.at)+' · '+esc(t.role)+'</small> '+esc(t.label)+' '+esc(t.error)+'</div>').join('')+'</details>'+
    '<div class="rc-secondary">'+(job.canUndo && job.status!=='cancelled'?action('undo','恢复上一版'):'')+
    (['partial','blocked'].includes(job.status)||job.status==='ready'&&job.budget===0?action('retry','重试未完成的查询'):'')+action('delete','删除委托','quiet')+'</div>';
  const board=root.querySelector('.rc-board');
  if(job.places || job.status==='question' && i.workflow || draft && (i.meeting || i.workflow && draft.options[choice]?.ordered)){
    const trace=root.querySelector('.rc-trace');
    const status=root.querySelector('.rc-status h3');
    const explanation=document.createElement('p');
    explanation.textContent=job.message;
    trace.querySelector('summary').after(explanation);
    const dialogue=root.querySelector('.dialogue');
    if(dialogue)trace.before(dialogue);
    const last=root.querySelector(':scope > .user');
    if(lastUser===job.text)last?.remove();
    else if(last)trace.append(last);
    if(i.meeting && draft && job.status==='ready')status.textContent=i.people.length+' 人会合 · '+draft.options.length+' 个候选地点';
  }
  const current=()=>late ? draft.compare[0].option : draft.options[choice];
  const pois=()=>draft.facilities.filter(p=>(filter==='全部'||p.tag===filter)&&(focus==null||p.index==null||p.index===focus));
  function pick(d,locate=false) {
    if(d.type==='alternative'){choice=d.index;late=false;focus=null;filter='全部';display();reveal();return;}
    selected=d;
    const member=d.type==='member'?current().reports[d.index]:null;
    const place=d.place || member?.person.place;
    if(d.type==='member' || d.type==='road' && d.index!=null) {
      focus=d.index;
      board.querySelectorAll('.rc-member').forEach((b,n)=>b.classList.toggle('selected',n===focus));
      drawList();
    }
    if(d.type!=='move'){
      const selectedLeg=d.leg?.order;
      board.querySelectorAll('.order-leg').forEach((b,n)=>b.setAttribute('aria-pressed',String(n+1===selectedLeg)));
      map.update({focus,selectedLeg,selectedPart:d.part,selectedLocation:place?.location,pois:!late && choice===draft.recommendation?pois():[]});
    }
    if(locate) {
      const points=member?[place.location,...member.legs.flatMap(l=>l.paths.flat()),current().place.location]:
        place?[place.location]:d.part?.path || (d.leg?[d.leg.from.location,...d.leg.paths.flat(),d.leg.to.location]:[]);
      if(points.length) map.locate(points);
    }
    const holder=board.querySelector('.rc-detail');
    holder.innerHTML=action('dismiss','×','rc-close')+explanation(d,current(),job);
    holder.querySelector('.rc-close').setAttribute('aria-label','关闭详情');
    holder.hidden=false;
    const subject=place?.name || (d.part?[d.part.road,d.part.direction].filter(Boolean).join(' '):d.leg?.from.name);
    if(subject)holder.insertAdjacentHTML('beforeend',action('reference','引用到对话','quiet'));
    holder.dataset.subject=subject||'';
    reveal();
    holder.scrollIntoView({block:'nearest'});
  }
  function display() {
    if(job.places){
      if(!browse)return;
      const status=root.querySelector('.rc-status');
      if(!job.places.items.length)status.querySelector('h3').textContent='暂未找到地点';
      if(job.places.items.length)glance?.(job.places.keywords.join('、')+' · '+job.places.items.length+' 个地点');
      map=showPlaces(board,job,browse,reference,reveal);
      return;
    }
    if(!draft) {
      if(job.preview) {
        const {rev,option}=job.preview;
        board.innerHTML='<p class="rc-meta">第 '+rev+' 版 · '+esc(option.place.name)+(option.latest?' · 原预计 '+clock(option.latest)+' 到达':'')+
          '</p>'+(i.meeting?'':timeSlider(i.time || clock(Date.now())));
        map=present(option,{readOnly:true,expired:true},()=>{},job.id+'-preview');
        bindSlider();
      }
      return;
    }
    map?.destroy();
    const o=current(),recommended=!late && choice===draft.recommendation;
    if((job.direct||o.journey) && !late)root.dataset.choice=String(choice);
    else delete root.dataset.choice;
    const reports=o.reports,legs=reports.flatMap(r=>r.legs),car=legs.some(l=>l.mode==='car');
    const alerts=recommended && !expired?draft.alerts:!recommended?legs.map(l=>l.forecastError).filter(Boolean):[];
    const notes=[...new Set([...draft.errors.filter(error=>!alerts.some(alert=>alert.startsWith(error))),...alerts])];
    const interests=i.interests;
    const tags=[...new Set([...interests,...draft.facilities.map(p=>p.tag)])];
    const timing=legs.some(l=>l.forecast)?'含高德预测':legs.some(l=>l.reference)?'按当前耗时试排':legs.some(l=>l.scheduled)?'按时段查询':'当前路线';
    const time=legs.length?clock(legs[0].departure):i.time || '12:00';
    board.innerHTML='<div class="rc-tabs">'+(draft.options.length>1?draft.options.map((x,n)=>action('candidate-'+n,
        journeyTab(draft,n)||(job.direct?'方案 '+(n+1):(draft.verified && n===draft.recommendation?'推荐 · ':'')+short((x.candidate||x.place).name,i.meeting?22:12))+' · '+(x.longest?x.longest+' 分':'待核实'),choice===n?'selected':'')).join(''):'')+
      (draft.compare[0]?.option?[action('base','原出发时刻',late?'':'selected'),action('late','对比时刻 · '+clock(draft.compare[0].at),late?'selected':'')].join(''):'')+'</div>'+
      '<div class="rc-grid"><div class="rc-visual"><div class="rc-detail" hidden></div>'+
      '<div class="rc-legend">'+badge(expired?'数据已过期':(legs.length?new Date(legs[0].departure+8*3600000).toISOString().slice(0,10)+' · ':'')+timing)+(car?['畅通','缓行','拥堵','严重拥堵','未知'].map((s,n)=>'<span><b class="rc-c'+n+'"></b>'+s+'</span>').join(''):'')+
      transitLegend(legs)+(!recommended?action('overlay','叠加原路线','quiet'):'')+action('straight','直线距离','quiet')+'</div>'+
      (i.meeting?'':timeSlider(time))+
      (recommended && tags.length?'<div class="rc-pois">'+action('scope-along','沿途',i.along?'selected':'')+
        action('scope-near','目的地附近',i.along?'':'selected')+'</div><div class="rc-pois rc-tags">'+
        ['全部',...tags].map(t=>action('filter-'+t,t,filter===t?'selected':'')).join('')+'</div><div class="rc-poi-list"></div>':'')+'</div>'+
      '<div class="rc-summary"><h2>'+esc(o.candidateKey==='via'?o.candidate.name+' → '+o.place.name:o.place.name)+'</h2><p class="rc-meta">'+esc(o.place.address)+' · '+(o.place.entrance?'高德入口':'地点坐标，入口待确认')+'</p>'+
      (o.unknown?'':'<div class="rc-totals"><div><strong>'+clock(o.latest)+'</strong><small>'+(i.meeting?'最晚抵达':'预计到达')+'</small></div>'+
        '<div><b>'+o.longest+'</b> 分钟<small>'+(i.meeting?'最长用时':'总用时')+'</small></div>'+
        '<div>'+(i.meeting?'<b>'+o.wait+'</b> 分钟<small>等待时间</small>':'<b>'+(reports[0].meters/1000).toFixed(1)+'</b> 公里<small>总距离</small>')+'</div></div>')+
      journeySummary(draft,o,i,expired)+
      (o.ordered?itinerary(o):!i.meeting && i.mode==='auto' && legs.length?'<strong class="auto-choice">'+(recommended?'智能推荐':'当前方案')+' · '+esc(journeyName(legs[0]))+'</strong>':'')+
      (job.direct && !o.ordered?action('edit-route','编辑路线 · 添加途经点','quiet'):'')+
      (!i.meeting && !o.ordered?legs.map(transitDetail).join(''):'')+
      '<details class="rc-sheet" open><summary>方案详情</summary>'+(o.ordered?'':reports.map((r,index)=>memberRow(r,index,index===focus)+chargeCard(r.charging)).join(''))+
      roadList(reports,expired)+
      (o.slack>=0 && o.slack!=null?'<p>距到达时限还有 '+o.slack+' 分钟</p>':'')+
      (o.onward?'<p>会合后停留 '+o.onward.stay+' 分钟，再步行 '+o.onward.leg.minutes+' 分钟，'+clock(o.onward.arrival)+' 到 '+esc(o.onward.leg.to.name)+
        (o.onward.slack>=0 && o.onward.slack!=null?'，距入场时限还有 '+o.onward.slack+' 分钟':'')+'</p>':'')+
      (o.reason&&!i.meeting?'<p class="notice">'+esc(o.reason)+'</p>':'')+comparison(job,o,recommended)+chargeCard(o.charging)+
      notes.map(t=>'<p class="rc-hint">'+esc(t)+'</p>').join('')+
      (legs.length?'<small>高德 · '+clock(Math.min(...legs.map(l=>l.at)))+' 起查询</small>':'')+'</details>'+
      '<div class="shareactions">'+(running?'':expired?action('refresh','更新路线','primary'):late?(!o.reason?action('use-time','按此时刻重算','primary'):''):!recommended && !job.direct && !o.journey && !o.unknown && !o.reason?action('use','使用这个地点','primary'):job.status==='ready' && !o.unknown && !o.reason?action('adopt','采用这份方案','primary'):'')+'</div></div></div>';
    if(job.direct && !o.ordered){
      const switcher=document.createElement('div');
      switcher.className='mode-switch';
      switcher.innerHTML=Object.entries(travelLabels).map(([mode,label])=>action('direct-'+mode,mode==='auto'?'智能':label,mode===i.mode?'selected':'')).join('');
      board.prepend(switcher);
    }
    const alternatives=i.meeting?[]:draft.options.map((option,index)=>({option,index})).filter(row=>row.index!==choice&&!row.option.reason);
    if(o.journey){
      const tabs=board.querySelector('.rc-tabs'),tab=tabs.querySelector('[data-route="candidate-'+draft.recommendation+'"]');
      if(tab)tabs.prepend(tab);
      const currentTab=tabs.querySelector('.selected');
      if(currentTab)tabs.scrollLeft=currentTab.getBoundingClientRect().left-tabs.getBoundingClientRect().left;
    }
    if(job.direct || i.workflow && (o.ordered||o.journey&&!o.candidate)) {
      const status=root.querySelector('.rc-status');
      status.querySelector('h3').textContent=o.reason|| (o.unknown?job.message:reports[0].person.place.name+' → '+o.place.name);
      if(!running && status.querySelector('button'))status.querySelector('button').textContent='刷新';
      board.querySelector('.rc-summary h2').hidden=true;
      board.querySelector('.rc-meta').hidden=true;
    }
    const switches=board.querySelectorAll('.mode-switch button,.rc-tabs button');
    for(const btn of switches)btn.setAttribute('aria-pressed',String(btn.classList.contains('selected')));
    const traffic=legs.flatMap(l=>l.traffic);
    const block=traffic.find(p=>p.status==='严重拥堵')||traffic.find(p=>p.status==='拥堵')||traffic.find(p=>p.status==='缓行');
    glance?.(expired?'路线待更新':o.unknown?'路线待确认':clock(o.latest)+' 到 · '+o.longest+' 分钟'+(block&&!block.forecast?' · '+block.status:''));
    if(car && !expired && block){
      const chip=document.createElement('button');
      chip.className='traffic-chip';
      chip.dataset.state=block.status;
      chip.textContent=[block.road,block.direction,block.status].filter(Boolean).join(' · ');
      chip.onclick=()=>{
        const index=reports.findIndex(r=>r.legs.some(l=>l.traffic.includes(block)));
        pick({type:'road',index,leg:reports[index].legs.find(l=>l.traffic.includes(block)),part:block},true);
      };
      board.querySelector('.rc-totals')?.after(chip);
    }
    board.querySelector('.rc-summary').prepend(board.querySelector('.rc-detail'));
    if(i.meeting){
      const tabs=board.querySelector('.rc-tabs');
      const recommendation=tabs.querySelector('[data-route="candidate-'+draft.recommendation+'"]');
      if(recommendation && draft.verified)tabs.prepend(recommendation);
      if(!recommended){
        const selectedTab=tabs.querySelector('.selected');
        if(selectedTab)tabs.scrollLeft=selectedTab.getBoundingClientRect().left-tabs.getBoundingClientRect().left;
      }
      const members=document.createElement('div');
      members.className='meeting-members';
      members.append(...board.querySelectorAll('.rc-sheet > .rc-member'));
      board.querySelector('.rc-meta').after(members);
      members.insertAdjacentHTML('beforebegin',meetingReason(draft,o,i));
      if(job.status==='ready' && legs.length){
        const date=new Date(legs[0].departure+8*3600000).toISOString().slice(5,10).replace('-','月')+'日';
        root.querySelector('.rc-status h3').textContent=i.people.length+' 人 · '+date+' · '+(expired?'数据已过期':timing);
      }
    }
    map=present(o,{focus,expired,alternatives,pois:recommended?pois():[]},pick,job.id+'-'+choice+'-'+late);
    bindSlider(late?new Date(draft.compare[0].at+8*3600000).toISOString().slice(0,10):i.date);
    drawList();
  }
  function bindSlider(date=i.date) {
    const slider=board.querySelector('input[type=range]');
    if(!slider)return;
    const targetTime=()=>clock(Number(slider.value)*60000-8*3600000);
    slider.oninput=()=>board.querySelector('output').textContent=targetTime();
    slider.onchange=()=>revise({fields:{time:targetTime(),date:date || ''}});
  }
  function drawList() {
    const list=board.querySelector('.rc-poi-list');
    if(list) list.innerHTML=pois().map((p,n)=>action('poi-'+n,short(p.name),'quiet')).join('') || '<small>本次查询没有匹配的设施</small>';
  }
  display();
  root.onchange=e=>{
    if(e.target.name==='ev') root.querySelector('.charge-fields').hidden=!e.target.checked;
  };
  root.onsubmit=e=>{e.preventDefault();revise({fields:readConfig(e.target,i.people)});};
  root.onclick=e=>{
    const btn=e.target.closest('[data-route]');
    if(!btn) return;
    const a=btn.dataset.route,idx=Number(a.split('-')[1]);
    if(a.startsWith('journey-')){
      const goal=a.slice(8);
      if(goal!==(i.journey?.goal||'balanced'))return revise({fields:{journey:{goal}}});
      return;
    }
    if(a.startsWith('facility-')){
      const feature=current().journey.features[idx],leg=current().reports[0].legs[feature.leg-1];
      return pick({type:'road',index:0,leg,place:{location:feature.location,name:featureTitle(feature.type)},feature},true);
    }
    if(a.startsWith('goal-')){
      const meetingGoal=a.slice(5);
      if(meetingGoal!==(i.meetingGoal||'balanced'))return revise({fields:{meetingGoal}});
      return;
    }
    if(a==='stagger')return revise({fields:{departurePolicy:i.departurePolicy==='flexible'?'fixed':'flexible'}});
    if(a==='adopt')return revise({index:choice},a);
    if(a==='edit-route')return revise({index:choice},a);
    if(a.startsWith('segment-'))return pick({type:'road',index:0,leg:current().reports[0].legs[idx]},true);
    if(a.startsWith('stop-')){
      const {place,stay,key}=current().stops[idx];
      return pick({type:'stop',place,stay,leg:current().reports[0].legs[idx-1],label:idx===0?'起点':key==='destination'?'终点':'途经点 '+idx},true);
    }
    if(a.startsWith('direct-')){
      const mode=a.slice(7);
      if(mode!==i.mode)revise({fields:{mode,compare:false}});
      return;
    }
    if(a==='add-member' || a==='remove-member')editMembers(e);
    else if(a.startsWith('choose-')) revise({location:job.choices[idx].location});
    else if(a.startsWith('member-')) pick({type:'member',index:idx},true);
    else if(a.startsWith('road-')) {
      const [,member,l,p]=a.split('-');
      const leg=current().reports[member].legs[l];
      pick({type:'road',index:Number(member),leg,part:leg.traffic[p]},true);
    }
    else if(a.startsWith('candidate-')) {choice=idx;focus=null;filter='全部';display();if(i.meeting||current().journey)reveal();}
    else if(a==='late' || a==='base') {late=a==='late';focus=null;filter='全部';display();}
    else if(a==='use-time') {
      const at=new Date(draft.compare[0].at+8*3600000).toISOString();
      revise({fields:{date:at.slice(0,10),time:at.slice(11,16),compare:false}});
    }
    else if(a.startsWith('scope-')) {
      const along=a==='scope-along';
      if(along!==!!i.along) revise({fields:{along}});
    } else if(a.startsWith('filter-')) {
      filter=a.slice(7);
      board.querySelectorAll('.rc-tags button').forEach(b=>b.classList.toggle('selected',b===btn));
      if(selected?.type==='poi' && !pois().includes(selected.place)) {
        selected=null;board.querySelector('.rc-detail').hidden=true;map.update({selectedLocation:null});
      }
      map.update({pois:pois()});drawList();
    } else if(a.startsWith('poi-')) pick({type:'poi',place:pois()[idx]},true);
    else if(a==='overlay') {
      const enabled=btn.classList.toggle('selected');
      btn.setAttribute('aria-pressed',String(enabled));
      map.update({original:enabled?draft.options[draft.recommendation]:null});
    }
    else if(a==='straight') {btn.classList.toggle('selected');map.update({straight:btn.classList.contains('selected')});}
    else if(a==='reference') reference(board.querySelector('.rc-detail').dataset.subject);
    else if(a==='dismiss') {
      board.querySelector('.rc-detail').hidden=true;focus=null;
      board.querySelectorAll('.rc-member').forEach(b=>b.classList.remove('selected'));
      board.querySelectorAll('.order-leg').forEach(b=>b.setAttribute('aria-pressed','false'));
      map.update({focus,selectedLeg:null,selectedLocation:null,selectedPart:null,pois:!late && choice===draft.recommendation?pois():[]});
      if(i.meeting)map.locate(routeCoordinates(current()));
      drawList();
    }
    else if(a==='use') revise({fields:{point:{...(current().candidate||current().place),key:current().candidateKey||'destination'}}});
    else if(a==='insert' && current().ordered)revise({index:choice,place:selected.place},'edit-route');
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
    return {id:uid(),name:p.name,address:p.address || '',kind,time:clock(when),mode,lng,lat,note};
  };
  const report=o.reports[0];
  if(!i.meeting) {
    nodes.push(node(report.legs[0].from,'start',report.legs[0].departure,report.legs[0].mode));
    for(const l of report.legs.slice(0,-1)) {
      const charge=o.charging?.stops.find(s=>s.station.location===l.to.location);
      nodes.push(node(l.to,charge?'charge':'spot',l.departure+l.minutes*60000,l.mode,charge?'到站预计剩余 '+charge.remaining.toFixed(1)+' km · 空枪待核实':'计划停留 '+(l.stay??i.stay??0)+' 分钟'));
    }
  }
  const meetingNode=node(o.place,o.onward?'spot':'end',o.latest,i.meeting?report.person.mode:report.legs.at(-1).mode,i.meeting?'共同会合点':'预计到达');
  nodes.push(meetingNode);
  if(o.onward) nodes.push(node(o.onward.leg.to,'end',o.onward.arrival,'walk','从会合点步行 '+o.onward.leg.minutes+' 分钟'));
  const members=i.meeting ? o.reports.map(r=>{
    const place=r.person.place,[lng,lat]=place.location.split(',').map(Number);
    const stops=r.legs.slice(0,-1).map(l=>node(l.to,'charge',l.departure+l.minutes*60000,'car','计划补能 · 实时空枪未知'));
    return {name:r.person.name,mode:r.person.mode,travelLabel:journeyName(r.legs[0]),transfers:r.legs[0]?.transfers,
      from:r.person.origin,origin:{name:place.name,lng,lat},minutes:r.minutes,stops};
  }) : [];
  return {id,title:i.roundTrip?i.origin+'往返 · '+report.legs[0].to.name:(i.meeting?'会合 · ':i.origin+' → ')+o.place.name,area:o.place.city,request:job.text,mode:report.person.mode,
    routeChoice:job.draft.recommendation,ev:!!i.ev || o.reports.some(r=>r.charging),plannerRev:job.rev,members,meetingNodeId:i.meeting?meetingNode.id:undefined,days:[{id:uid(),title:i.date || '行程',nodes}]};
}
