import {uid,read,save,navLink} from './model.js';
import {presets,renderMission,missionTrip} from './mission.js';
import {routeMap} from './route-map.js';

const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=m=>[Math.floor(m/60),m%60].map(x=>String(x).padStart(2,'0')).join(':');
const exampleText='周六 14:00 从苏州站出发，17:00 前回站，步行，想逛一条老街，你来选。';
const active=j=>['running','retrying'].includes(j?.status);
const button=(action,label,cls='outline')=>'<button type="button" data-plan="'+action+'" class="'+cls+'">'+label+'</button>';
const stamp=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
async function api(path='',options={}) {
  const response=await fetch('/api/tasks'+path,{cache:'no-store',...options});
  const data=await response.json();
  if (!response.ok) throw Object.assign(Error(data.error),{status:response.status});
  return data;
}
function itinerary(j) {
  const {station,best}=j.draft;
  const {start,stay,day}=j.intent;
  const title=(j.demo?'示例 · ':'')+'苏州站往返 · '+best.place.name;
  function node(place,kind,at,note) {
    const [lng,lat]=place.location.split(',').map(Number);
    return {id:uid(),name:place.name,kind,time:time(at),mode:'walk',lng,lat,note};
  }
  return {id:'plan-'+j.id,title,area:'江苏 · 苏州',mode:'walk',request:j.text,plannerRev:j.rev,demo:j.demo,
    days:[{id:uid(),title:day || '步行往返',nodes:[
      node(station,'start',start,'步行前往'+best.place.name),
      node(best.place,'culture',start+best.out.minutes,'停留 '+stay+' 分钟，'+time(start+best.out.minutes+stay)+' 离开'),
      node(station,'end',best.arrival,'距返站时限还有 '+best.slack+' 分钟')
    ]}]};
}
function proposal(j) {
  const best=j.draft?.best, i=j.intent, parts=[];
  if (best) {
    parts.push('<h3>'+escape(best.place.name)+'</h3><p>'+time(i.start)+' 苏州站出发 → '+time(i.start+best.out.minutes)+' 到达 → '+time(best.arrival)+' 回站</p>',
      '<p>去程 '+best.out.minutes+' 分钟，回程 '+best.back.minutes+' 分钟，往返 '+((best.out.meters+best.back.meters)/1000).toFixed(1)+' 公里。'+
      '停留 '+i.stay+' 分钟，距 '+time(i.end)+' 还有 '+best.slack+' 分钟。最晚 '+time(i.end-best.back.minutes)+' 折返。</p>');
    if (j.previous) {
      const delta=best.arrival-j.previous.arrival;
      parts.push('<p>相对上一版：'+escape(j.previous.name)+' → '+escape(best.place.name)+'，'+(delta?'返站'+(delta>0?'推迟':'提前')+Math.abs(delta)+' 分钟':'返站时间相同')+'。</p>');
    }
    if (!j.demo) {
      const [lng,lat]=best.place.location.split(',').map(Number);
      if (best.out.line?.length && best.back.line?.length) parts.push('<div class="rc-map plan-map" aria-label="高德往返步行路线"></div>');
      parts.push('<a target="_blank" rel="noopener" href="'+escape(navLink({lng,lat,name:best.place.name},'walk'))+'">在高德查看目的地步行导航</a>');
    }
  }
  if (j.draft) {
    const rows=j.draft.options.map(o=>{
      const cost=o.slack==null?'路段数据不全':o.slack<0?'预计超时 '+(-o.slack)+' 分钟':'返站余量 '+o.slack+' 分钟';
      return '<li>'+escape(o.place.name)+' · 去程 '+(o.out?.minutes??'未知')+' / 回程 '+(o.back?.minutes??'未知')+' 分钟 · '+cost+'</li>';
    }).join('');
    parts.push('<details><summary>查看候选与查询依据</summary><ul>'+rows+'</ul><small>'+
      (j.demo?'固定示例数据':'高德地点搜索、周边检索、步行路径规划')+' · 停留时长为可调整的计划值'+
      (best?' · 步行查询 '+stamp(best.back.at):'')+'</small></details>');
  }
  return parts.join('');
}

export function planner(onAdopt,notify) {
  const card=document.createElement('section');
  card.className='panel planner';
  card.innerHTML='<div class="rc-intro"><h2>这次想怎么走？</h2><div class="task-history"></div></div>'+
    '<form class="form" id="plan-start"><textarea aria-label="出行需求" maxlength="600" required name="text" placeholder="告诉路克出发地、想去的地方和时间安排"></textarea>'+
    '<div class="plan-tools">'+presets.map(([name],n)=>button('preset-'+n,name,'rc-preset')).join('')+
    '<button class="primary" type="submit">帮我规划</button></div></form><div class="task-output"></div>'+
    '<div class="rc-footer"><small class="plan-sync" role="status"></small>'+button('example','试用固定数据示例','quiet')+'</div>';
  const form=card.querySelector('#plan-start'), output=card.querySelector('.task-output'),history=card.querySelector('.task-history'),sync=card.querySelector('.plan-sync');
  form.elements.text.value=read('plan.input',presets[0][1]);
  form.elements.text.oninput=()=>save('plan.input',form.elements.text.value);
  let selected=read('plan.selected',''), job, signature='', list=[], syncing=null, online=false, lastSync='';
  let dispose,expiration;
  function show(j) {
    job=j;
    const next=JSON.stringify(j);
    if (next===signature) return;
    signature=next;
    dispose?.();dispose=null;clearTimeout(expiration);
    if (!j) {output.innerHTML='';return;}
    if(j.mission) {
      const editKey='plan.edit.'+j.id;
      const edit=read(editKey,'');
      const wasEditing=output.querySelector('.plan-edit input')===document.activeElement;
      output.innerHTML='<div class="rc-mission"></div>'+(j.status!=='cancelled'?'<form class="form plan-edit"><label>继续调整<input name="change" required maxlength="600" placeholder="例如：晚半小时出发" value="'+escape(edit)+'"></label><button class="outline">提交调整</button></form>':'');
      const input=output.querySelector('.plan-edit input');
      if(input) {
        input.oninput=()=>save(editKey,input.value);
        if(wasEditing) input.focus({preventScroll:true});
      }
      dispose=renderMission(output.querySelector('.rc-mission'),j,(data,a='revise')=>{
        if (a==='adopt') return perform(null,'adopt');
        if(a==='delete') return send('/'+j.id,{},'DELETE');
        return send('/'+j.id+'/'+a,{rev:j.rev,...data});
      });
      if(j.draft?.expires>Date.now()) expiration=setTimeout(()=>{
        if (selected!==j.id || job?.rev!==j.rev) return;
        signature='';
        if(!document.hidden && card.isConnected && !output.querySelector('details[open]')) send('/'+j.id+'/refresh',{rev:j.rev});
        else show(j);
      },j.draft.expires-Date.now()+100);
      return;
    }
    const note=j.lastEdit?'<p>本轮调整：'+escape(j.lastEdit)+'</p>':'';
    const choices=(j.choices||[]).map((c,idx)=>button('choice-'+idx,escape(c.name+' '+c.address))).join('');
    const controls=[];
    if (j.status==='ready') controls.push(button('adopt','采用这份方案','primary'));
    if (['blocked','partial'].includes(j.status)) controls.push(button('retry','重试未完成的查询'));
    if (active(j) || j.status==='question') controls.push(button('cancel','取消规划'));
    controls.push(button('delete','删除委托','quiet'));
    const editKey='plan.edit.'+j.id;
    output.innerHTML='<div class="plan-result"><small>'+escape(j.demo?'固定数据示例':'高德步行规划')+' · 第 '+j.rev+' 版 · 已完成 '+j.completed+' 项查询</small><p>'+escape(j.text)+'</p>'+note+'<b role="status">'+escape(j.message)+'</b>'+proposal(j)+'<div class="shareactions">'+choices+controls.join('')+'</div></div>'+
      (j.status!=='cancelled'?'<form class="form plan-edit"><label>'+ (j.status==='question'?'补充信息':'调整要求')+'<input name="change" required maxlength="600" placeholder="例如：多逛半小时" value="'+escape(read(editKey,''))+'"></label><button class="outline">提交调整</button></form>':'');
    const input=output.querySelector('input');
    if(input) input.oninput=()=>save(editKey,input.value);
    const canvas=output.querySelector('.plan-map'),best=j.draft?.best;
    if (canvas && best) {
      const station=j.draft.station;
      const legs=[{to:best.place,paths:[best.out.line,best.back.line],mode:'walk',traffic:[]}];
      const place=best.place;
      const map=routeMap(canvas,{place,reports:[{person:{place:station},legs}]},
        {readOnly:true},()=>notify('去程 '+best.out.minutes+' 分钟，回程 '+best.back.minutes+' 分钟'));
      dispose=()=>map.destroy();
    }
  }
  function menu() {
    if (!list.length) {history.replaceChildren();return;}
    const selector=document.createElement('select');
    selector.setAttribute('aria-label','查看规划委托');
    for (const j of list) selector.add(new Option((j.demo?'示例 · ':'')+j.text.slice(0,36),j.id,false,j.id===selected));
    selector.onchange=()=>{selected=selector.value;save('plan.selected',selected);run();};
    history.replaceChildren(selector);
  }
  async function refresh() {
    const data=await api('?brief=1');
    list=data.jobs;if(!list.some(j=>j.id===selected)) selected=list[0]?.id||'';
    menu();
    const current=list.find(j=>j.id===selected);
    if(!current) show(null);
    else if(!signature || job?.id!==current.id || active(job) || job.rev!==current.rev || job.status!==current.status) {
      const detail=await api('/'+current.id);
      if(selected===detail.id) show(detail);
    }
    online=true;lastSync=stamp(Date.now());
    sync.textContent=data.configured?'高德地图服务 · '+(data.model?'模型辅助规划':'本地策略规划'):'实时查询需要服务端配置 AMAP_WEB_KEY';
  }
  function run(op) {
    if (syncing) return op ? syncing.then(()=>run(op)) : syncing;
    syncing=synchronize(op).finally(()=>{syncing=null;});
    return syncing;
  }
  async function synchronize(op) {
    try {
      if (op && !sessionStorage.getItem('rc.plan.pending')) sessionStorage.setItem('rc.plan.pending',JSON.stringify(op));
      if (!online) await refresh();
      const saved=JSON.parse(sessionStorage.getItem('rc.plan.pending') || 'null');
      if (saved) {
        const j=await api(saved.path,{method:saved.method||'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(saved.data)});
        sessionStorage.removeItem('rc.plan.pending');
        if (saved.path.endsWith('/revise')) save('plan.edit.'+j.id,'');
        if (j.id) {selected=j.id;save('plan.selected',selected);show(j);}
      }
      await refresh();
    } catch(e) {
      if (e.status) {sessionStorage.removeItem('rc.plan.pending');notify(e.message);await refresh().catch(()=>{});}
      else {online=false;sync.textContent='连接中断。'+(lastSync?'上次同步 '+lastSync+'。':'')+'重连后继续。';}
    }
  }
  let sending=null;
  function send(path,data,method) {
    if (sending) return sending;
    sending=run({path,method,data:{...data,requestId:uid()}}).finally(()=>{sending=null;});
    return sending;
  }
  form.onsubmit=e=>{e.preventDefault();send('',{text:form.elements.text.value,demo:false});};
  card.addEventListener('submit',e=>{
    if (!e.target.matches('.plan-edit')) return;
    e.preventDefault();
    const text=e.target.elements.change.value;
    send('/'+job.id+'/revise',{rev:job.rev,text});
  });
  async function perform(e,action) {
    const a=action || e.target.closest('[data-plan]')?.dataset.plan;
    if (!a) return;
    if (a==='example') return send('',{text:exampleText,demo:true});
    if (a.startsWith('preset-')) {
      form.elements.text.value=presets[Number(a.slice(7))][1];form.elements.text.oninput();form.elements.text.focus();return;
    }
    if (!job) return;
    const path='/'+job.id;
    if (a==='adopt') {
      try {
        const current=await api(path);
        if(current.rev!==job.rev || current.status!=='ready') throw Error('方案有更新，请查看新版本。');
        if(current.mission) {
          if(current.draft.expires<=Date.now()) return send(path+'/refresh',{rev:current.rev});
          return await onAdopt(missionTrip(current));
        }
        if(Date.now()-Math.min(current.draft.best.out.at,current.draft.best.back.at)>1800000) {
          await send(path+'/retry',{rev:current.rev});return notify('正在更新已过期的步行路程，请核对后采纳。');
        }
        await onAdopt(itinerary(current));
      } catch(e){notify(e.message);}
    } else if (a.startsWith('choice-')) {
      send(path+'/revise',{rev:job.rev,location:job.choices[Number(a.slice(7))].location});
    } else if (a==='delete') send(path,{},'DELETE');
    else send(path+'/'+a,{rev:job.rev});
  }
  card.addEventListener('click',perform);
  run();
  setInterval(()=>{if (!document.hidden && (active(job) || !online || card.isConnected)) run();},2000);
  window.addEventListener('online',()=>run());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) run();});
  return {card,focus(){card.scrollIntoView({block:'start'});form.elements.text.focus();}};
}
