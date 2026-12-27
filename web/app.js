import {uid,kinds,modes,navLink,read,save,point,distance} from './model.js';
import {loadTrips,saveTrip,adoptTrip} from './trip-store.js';
import {planner} from './planner.js';
import {draw} from './map.js';
import {BrowserRecorder} from './recorder.js';
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic=k=>'<i data-i="'+k+'"></i>';
const btn=(action,text,icon,cls='outline')=>'<button class="'+cls+'" data-act="'+action+'">'+(icon?ic(icon):'')+text+'</button>';
let tripOpen=false;
const dialog=$('#dialog');let trips=await loadTrips().catch(()=>[]),t=trips.find(x=>!x.sample && !x.demo && x.id===read('current',''))||trips.find(x=>!x.sample && !x.demo),day=0,view='plan',track=t?read('track.'+t.id,null):null;
const recorder=new BrowserRecorder(data=>{
 if(data && data.trip===t.id)track=data;
 render();
});
const hiddenStatus='网页在后台，等待返回';
document.addEventListener('visibilitychange',()=>{
 if(!recorder.trip)return;
 if(document.hidden && recorder.watch!==null)recorder.pause(hiddenStatus);
 else if(!document.hidden && recorder.status===hiddenStatus)recorder.start(recorder.trip);
});
window.addEventListener('pagehide',()=>{if(recorder.trip)recorder.end()});
function recordingCard(){
 const active=recorder.watch!==null, session=recorder.trip===t.id;
 const start=active?btn('webpause','暂停','pause','outline'):btn('webstart',session?'继续记录':'开始网页记录','play','primary');
 const status=recorder.status || (track?'已保存':'尚未开始');
 return '<section class="card subcard"><div class="row"><h2>'+esc(t.title)+'</h2><span class="tag">'+esc(status)+'</span></div><p>打开网页并允许定位，即可自动记录。暂停、锁屏或离开页面时分段保存，返回后可继续。</p><div class="shareactions">'+start+(session?btn('webend','结束记录','square'):'')+'</div></section>'+
 '<div class="shareactions trackactions">'+btn('import','导入轨迹','upload')+(track?btn('export','导出轨迹','download'):'')+btn('handoff','Android 后台记录','arrow-up-right','quiet')+'</div>';
}
const names={plan:'行程规划',notes:'打卡手记',track:'轨迹记录'};
const stops=()=>t.days[day].nodes;
function selectTrip(trip){
 tripOpen=true;t=trip;day=0;view='plan';track=read('track.'+t.id,null);recorder.status='';save('current',t.id);
}
const store=async()=>{
 const edited=t;
 try{const saved=await saveTrip(edited);edited.version=saved.version;save('current',edited.id)}
 catch(e){trips=await loadTrips();selectTrip(trips.find(x=>x.id===edited.id)||trips[0]);dialog.close();render();throw e}
};
const planning=planner(async trip=>{
 if(recorder.trip)throw Error('请先结束当前轨迹记录。');
 const saved=await adoptTrip(trip);
 trips=await loadTrips();selectTrip(trips.find(x=>x.id===saved.id));dialog.close();render();
 notify('方案已保存到我的行程');
},notify);
$('#page').append(planning.card);
function icons(){document.querySelectorAll('[data-i]').forEach(e=>e.style.setProperty('--icon','url(/icons/'+e.dataset.i+'.svg)'))}
function modal(title,body){$('#modal').innerHTML='<div class="modhead"><h2>'+esc(title)+'</h2>'+btn('close','', 'x','iconbtn')+'</div>'+body;dialog.querySelector('[data-act=close]').setAttribute('aria-label','关闭');if(!dialog.open)dialog.showModal();icons()}
function notify(s){$('#toast').textContent=s;$('#toast').classList.add('show');clearTimeout(notify.timer);notify.timer=setTimeout(()=>$('#toast').classList.remove('show'),3500)}
function render(){
$('#nav').innerHTML=Object.entries(names).map(([v,n],i)=>btn(v,n,['map-pinned','notebook-pen','activity'][i],'navitem '+(v===view?'active':''))).join('');
 const tray=$('#trip-view');
 tray.hidden=!tripOpen || !t;
 if(tray.hidden){tray.replaceChildren();icons();return;}
 const all=t.days.flatMap(d=>d.nodes),nd=stops();
 let body='<div class="pagehead"><h1>'+(view==='plan'?'我的行程':names[view])+'</h1>'+btn('planner','返回地图','chevron-left','quiet')+'</div>';
 if(view==='plan'){
 body+='<section class="hero other"><div><div class="place">'+ic('map-pin')+esc(t.area||'我的行程')+'</div><h2>'+esc(t.title)+'</h2><div class="meta"><span>'+ic('calendar')+t.days.length+' 天行程</span><span>'+ic('signpost')+all.length+' 个地点</span><span>'+ic('compass')+esc(t.members?.length?'多人会合':t.ev?'纯电自驾':modes[t.mode])+'</span></div></div>'+btn('edit','编辑行程','pencil','heroaction')+'</section>';
 body+='<div class="workgrid">';
 body+='<section class="panel"><div class="sectiontitle"><h2 class="headingicon">'+ic('list-tree')+'行程安排</h2>'+btn('add','添加地点','plus','quiet')+'</div><div class="days">'+t.days.map((d,i)=>btn('day-'+i,'第 '+(i+1)+' 天',null,'day '+(day===i?'on':''))).join('')+btn('moreday','','plus','day')+'</div><div class="nodes">'+(nd.map((n,i)=>'<button class="stop" data-act="node-'+i+'"><span class="stopnum">'+(i+1)+'</span><span class="stopcopy"><b>'+esc(n.name)+'</b><small>'+esc([n.time,n.note].filter(Boolean).join(' · ')||'查看地点详情')+'</small></span><span class="tag '+n.kind+'">'+ic(kinds[n.kind][1])+kinds[n.kind][0]+'</span>'+ic('chevron-right')+'</button>').join('')||'<p class="empty">添加当天的第一站。</p>')+'</div><div class="footrow">'+btn('suggest','沿途推荐','compass','quiet')+btn('calculate','计算路程','route','quiet')+'</div></section></div>';
 body+='<div class="recordbar"><div class="recordintro"><span class="recordico">'+ic('activity')+'</span><div><h3>记录实际轨迹</h3><p>开启网页定位，把走过的路保存在本机。</p></div></div>'+btn('track','进入轨迹记录','arrow-right')+'</div>';
 }else if(view==='notes'){const notes=read('notes.'+t.id,[]);body+='<div class="row"><h2>'+esc(t.title)+'</h2>'+btn('checkin','手动打卡','plus')+'</div>'+notes.map((n,i)=>'<article class="card subcard"><div class="row"><h3>'+esc(n.place)+'</h3>'+btn('delnote-'+i,'删除','trash-2','quiet')+'</div><small>'+esc(n.date)+'</small><p>'+esc(n.text)+'</p>'+(n.photo?'<img class="checkphoto" src="'+esc(n.photo)+'" alt="打卡照片">':'')+'</article>').join('');if(!notes.length)body+='<p class="empty">还没有打卡。记下今天遇到的第一个地方。</p>';
 }else{body+=recordingCard();if(track)body+='<div class="card subcard"><div class="sectiontitle"><h2>实际轨迹</h2>'+(recorder.trip?'':btn('deltrack','删除轨迹','trash-2','quiet'))+'</div><p>'+track.points.length+' 个采样点 · '+(track.km||0).toFixed(2)+' km</p><canvas class="trackplot" id="actual"></canvas></div>';}
 tray.innerHTML=body;
 icons();paint();
 if(view==='plan')planning.showSaved(t,nd,i=>details(i));
}
function paint(){if(!t)return; if($('#actual')&&track){const segs=[];let last=null;for(const [s,,lng,lat] of track.points){if(s!==last)segs.push([]);segs.at(-1).push({lng,lat});last=s}draw($('#actual'),segs.flat(),segs)}}
window.addEventListener('resize',paint);
const field=(label,name,value='',type='text',required=false)=>'<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+(required?'required':'')+'></label>';
const select=(label,name,opts,val)=>'<label>'+label+'<select name="'+name+'">'+Object.entries(opts).map(([k,v])=>'<option value="'+k+'" '+(k===val?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>';
function form(title,content,submit,action){modal(title,'<form class="form">'+content+'<button class="primary" type="submit">'+submit+'</button></form>');$('#modal form').onsubmit=async e=>{e.preventDefault();try{await action(Object.fromEntries(new FormData(e.target)));await store();dialog.close();render()}catch(err){notify(err.message)}}}
async function api(name,param){const r=await fetch('/api/'+name+'?'+new URLSearchParams(param));const data=await r.json();if(data.error)throw Error(data.error);return data}
let picked=null;
function nodeform(i,seed={}){const n=stops()[i]||seed;picked=null;
 form(i==null?'添加地点':'编辑地点',field('地点名称','name',n.name,'text',true)+'<div><button type="button" id="lookup" class="outline">从高德查找位置</button><div id="results" class="results"></div></div>'+select('地点类型','kind',Object.fromEntries(Object.entries(kinds).map(([k,v])=>[k,v[0]])),n.kind||'spot')+select('到此交通方式','mode',modes,n.mode||t.mode)+field('计划时间','time',n.time,'time')+field('备注','note',n.note),'保存地点',f=>{const updated={...n,...f,id:n.id||uid(),...(picked||(!n.name||n.name!==f.name?{lng:null,lat:null,address:''}:{}))};if(i==null)stops().push(updated);else stops()[i]=updated});
 $('#lookup').onclick=async()=>{try{const data=await api('search',{keywords:$('#modal [name=name]').value});const results=$('#results');results.replaceChildren();for(const poi of data.pois.slice(0,5)){const b=document.createElement('button');b.type='button';b.textContent=poi.name+' · '+poi.cityname;b.onclick=()=>{const [lng,lat]=poi.location.split(',').map(Number);picked={lng,lat,address:typeof poi.address==='string'?poi.address:''};$('#modal [name=name]').value=poi.name;results.textContent='已选位置'};results.append(b)}if(!data.pois.length)results.textContent='没有匹配地点';}catch(e){notify(e.message)}};
}
let currentNode=0;
function details(i) {
 currentNode=i;
 const n=stops()[i];
 const meeting=t.members?.length && (t.meetingNodeId ? n.id===t.meetingNodeId : n.kind==='end');
 const members=meeting ? t.members : [{mode:n.mode}];
 const navigation=(t.demo||t.sample)?'<span class="notice">历史示例地点，需重新确认后导航</span>':members.map(person=>{
   const sequence=[...(person.stops || []),n];
   return sequence.map((stop,index)=>{
     const prefix=(person.name?person.name+' · ':'')+(sequence.length>1?(index+1)+'. '+stop.name+' · ':'');
     const label=person.name ? prefix+(person.travelLabel||modes[person.mode])+'导航' : '用高德打开';
     const from=sequence[index-1] || (meeting?person.origin:stops()[i-1]);
     return (person.transfers?.length?'<p class="note">'+esc(person.name+' · '+person.transfers.join('，'))+'</p>':'')+
       '<a class="primary" href="'+esc(navLink(stop,person.mode,{from}))+'" target="_blank" rel="noopener">'+esc(label)+'</a>'+
       '<a class="outline" href="'+esc(navLink(stop,person.mode,{native:false,from}))+'" target="_blank" rel="noopener">'+esc(prefix+'高德网页版')+'</a>';
   }).join('');
 }).join('');
 modal(n.name,'<p class="note">'+esc(n.note||'暂无备注')+'</p><div class="shareactions">'+navigation+(t.demo||t.sample?'':btn('copy-stop','复制目的地','map-pin'))+btn('at','打卡','camera')+btn('change','编辑','pencil')+btn('earlier','提前一站','arrow-up')+btn('remove','移除','trash-2')+'</div>');
}
function setMenu(open){
 $('#rail').hidden=!open;
 $('[data-act=menu]').setAttribute('aria-expanded',String(open));
}
document.addEventListener('click',e=>{if(!e.target.closest('#rail,[data-act=menu]'))setMenu(false);});
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||dialog.open)return;
 if(!$('#rail').hidden)setMenu(false);else if(tripOpen)dispatch('planner');
});
async function dispatch(a){
 if((t?.demo || t?.sample) && ['calculate','suggest','handoff'].includes(a)) {notify('示例行程使用固定地点。请用“帮我规划”生成可导航的真实行程。');return}
 if(a==='webstart'){recorder.start(t.id);return}
 if(a==='webpause'){recorder.pause();return}
 if(a==='webend'){recorder.end();return}
 if(a==='export'&&track){
  const href=URL.createObjectURL(new Blob([JSON.stringify(track)],{type:'application/json'}));
  const link=document.createElement('a');link.href=href;link.download=t.title+'-轨迹.json';link.click();
  setTimeout(()=>URL.revokeObjectURL(href),10000);return;
 }
 if((a==='new'||a.startsWith('trip-')||a==='import')&&recorder.trip){notify('请先在轨迹记录页结束当前记录。');return}
 if(a==='menu'){setMenu($('#rail').hidden);return;}
 setMenu(false);
 if(names[a]){
   if(!t){notify('请先新建或选择一个行程。');return;}
   tripOpen=true;view=a;render();return;
 }
 if(a==='close'){dialog.close();return}
 if(a==='planner'){
   view='plan';tripOpen=false;dialog.close();render();planning.showSaved(null);return;
 }
 if(a==='library'){const latest=await loadTrips();modal('我的行程',btn('new','新建行程','plus','choice')+
    (latest.length?latest.map(x=>btn('trip-'+esc(x.id),esc(x.title)+(x.sample||x.demo?' · 历史示例':''),'folder','choice')).join(''):'<p class="empty">还没有行程，采用路线后可以在这里找到。</p>'));return}
 if(a.startsWith('trip-')){trips=await loadTrips();const selected=trips.find(x=>x.id===a.slice(5));if(!selected)throw Error('未找到行程');selectTrip(selected);dialog.close();render();return}
 if(a==='new'||a==='edit'){const v=a==='edit'?t:{};form(a==='new'?'新建行程':'编辑行程',field('行程名称','title',v.title,'text',true)+field('目的地区域','area',v.area)+field('行程偏好','request',v.request)+select('主要交通方式','mode',modes,v.mode||'car')+(a==='new'?field('出发地','origin')+field('目的地','end'):''),'保存行程',f=>{if(a==='new'){recorder.status='';tripOpen=true;t={id:uid(),days:[{id:uid(),nodes:[f.origin,f.end].flatMap((name,i)=>name?[{id:uid(),name,kind:i?'end':'start',mode:f.mode}]:[])}]};trips.push(t);day=0;track=null;view='plan'}Object.assign(t,{title:f.title,area:f.area,request:f.request,mode:f.mode,ev:f.mode==='car'&&!!t.ev})});return}
 if(a.startsWith('day-'))day=+a.slice(4);
 else if(a==='moreday'){t.days.push({id:uid(),nodes:[]});day=t.days.length-1;await store()}
 else if(a==='add'){nodeform(null);return}
 else if(a.startsWith('node-')){details(+a.slice(5));return}
 else if(a==='copy-stop'){
   const n=stops()[currentNode],value=[n.name,n.address,point(n)?n.lng+','+n.lat:''].filter(Boolean).join(' ');
   try{await navigator.clipboard.writeText(value);notify('目的地已复制')}
   catch{modal('复制目的地','<p>选中文字即可复制到地图。</p><textarea readonly>'+esc(value)+'</textarea>');$('#modal textarea').select()}
   return;
 }
 else if(a==='change'){nodeform(currentNode);return}
 else if(a==='earlier'){if(!currentNode)return notify('已经是第一站');const n=stops().splice(currentNode,1)[0];stops().splice(currentNode-1,0,n);await store();dialog.close()}
 else if(a==='remove'){stops().splice(currentNode,1);await store();dialog.close()}
 else if(a==='at'||a==='checkin'){form('手动打卡',field('地点','place',a==='at'?stops()[currentNode].name:'','text',true)+field('手记','text')+'<label>照片（可选）<input type="file" name="photo" accept="image/*"></label>','保存打卡',async f=>{let photo='';if(f.photo.size){if(f.photo.size>1200000)throw Error('请选择小于 1.2 MB 的照片');photo=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=no;r.readAsDataURL(f.photo)})}save('notes.'+t.id,[{place:f.place,text:f.text,date:new Date().toLocaleString(),photo},...read('notes.'+t.id,[])]);view='notes'});return}
 else if(a.startsWith('delnote-')){const notes=read('notes.'+t.id,[]);notes.splice(+a.slice(8),1);save('notes.'+t.id,notes)}
 else if(a==='handoff'){const data={id:t.id,title:t.title,stops:t.days.flatMap(d=>d.nodes.map(n=>({name:n.name,url:navLink(n,n.mode)})))};modal('Android 连续记录','<p class="note">首次使用请安装记录端，再打开当前行程。在手机上点“开始记录”并允许精确位置。看到定位点增加后，即可切到高德导航或锁屏。</p><div class="shareactions"><a class="primary" href="routecare://record?data='+encodeURIComponent(JSON.stringify(data))+'">打开当前行程</a><a class="outline" href="/downloads/RouteCare.apk" download>下载 Android 安装包</a></div>');return}
 else if(a==='import'){const f=document.createElement('input');f.type='file';f.accept='.json';f.onchange=async()=>{try{const data=JSON.parse(await f.files[0].text());if(data.format!=='routecare-track-1'||data.trip!==t.id||!Array.isArray(data.points)||!data.points.every(p=>Array.isArray(p)&&p.length===4&&p.every(Number.isFinite)&&point({lng:p[2],lat:p[3]})))throw Error('请选择当前行程导出的轨迹文件');let km=0;data.points.forEach((p,i)=>{const last=data.points[i-1];if(last&&last[0]===p[0])km+=distance({lng:last[2],lat:last[3]},{lng:p[2],lat:p[3]})/1000});data.km=km;save('track.'+t.id,data);track=data;render()}catch(e){notify(e.message)}};f.click();return}
 else if(a==='deltrack'){save('track.'+t.id,null);track=null}
 else if(a==='calculate'){const ns=stops();if(ns.length<2)throw Error('请先添加至少两个地点');let out=[];for(let i=1;i<ns.length;i++){const p=ns[i-1],n=ns[i];let result='请先从高德查找位置';if(point(p)&&point(n)){if(['car','walk','ride'].includes(n.mode)){const d=await api(n.mode,{origin:p.lng+','+p.lat,destination:n.lng+','+n.lat,cartype:t.ev?'1':'0'});const route=d.route?.paths?.[0];result=route?(Number(route.distance)/1000).toFixed(1)+' km · '+Math.ceil(Number(route.cost?.duration??route.duration)/60)+' 分钟':'未找到可行路线'}else result='在高德查看换乘与班次'}out.push(esc(p.name+' → '+n.name)+'<br>'+esc(result))}modal('逐段路程',out.map(s=>'<p class="subcard">'+s+'</p>').join(''));return}
 else if(a==='suggest'){const anchor=stops().find(point);if(!anchor)throw Error('请先给途经点选择高德位置');const words='';modal('沿途推荐','<p class="note">按当天已定位节点查找附近地点，可修改关键词。</p>'+field('搜索关键词','keyword',words)+btn('searchrec','查询推荐','search')+'<div id="results"></div>');return}
 else if(a==='searchrec'){const k=$('[name=keyword]').value.trim();if(!k)return notify('请输入要搜索的地点或类型');const seen=new Set(),found=[];for(const p of stops().filter(point).slice(0,6)){const r=await api('around',{keywords:k,location:p.lng+','+p.lat});for(const n of r.pois.slice(0,2))if(!seen.has(n.id)){seen.add(n.id);found.push(n)}}const holder=$('#results');if(!holder)return;holder.replaceChildren();for(const n of found){const b=document.createElement('button');b.className='choice';b.textContent=n.name+' ＋';b.onclick=()=>{const [lng,lat]=n.location.split(',').map(Number);nodeform(null,{name:n.name,lng,lat,kind:'spot'})};holder.append(b)}if(!found.length)holder.textContent='附近没有匹配的地点';return}
 render();
}
document.addEventListener('click',e=>{const a=e.target.closest('[data-act]');if(a)dispatch(a.dataset.act).catch(err=>notify(err.message))});render();
