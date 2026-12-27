import {explorer} from './explore.js';
import {routeEditor} from './route-editor.js';
import {isWaypoint,travelLabels,waypointKey} from './itinerary.js';
import {uid,read,save} from './model.js';
import {renderMission,missionTrip,meetingForm,editMembers,readConfig} from './mission.js';
import {createSheet} from './sheet.js';
import {icon,symbol,button} from './ui.js';

const active=j=>['running','retrying'].includes(j?.status);
const titles={route:'路线规划',multi:'多程规划',nearby:'附近地点',charge:'附近充电站',ev:'新能源规划',meeting:'多人会合'};
function workflowFor(job){
  const i=job?.intent;
  if(!i || job.status==='cancelled')return '';
  if(i.nearby)return i.workflow;
  if(i.meeting)return 'meeting';
  if(i.ev)return 'ev';
  if(i.legModes?.length)return 'multi';
  return i.workflow || (job.direct||job.draft?'route':'');
}
const stamp=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
async function api(path='',options={}) {
  const response=await fetch('/api/tasks'+path,{cache:'no-store',...options});
  const data=await response.json();
  if (!response.ok) throw Object.assign(Error(data.error),{status:response.status});
  return data;
}

export function planner(onAdopt,notify) {
  const card=document.createElement('div');
  card.className='planner';
  card.innerHTML='<div class="map-stage"></div>'+
    '<section class="assistant" aria-label="智能出行规划" data-level="compact">'+
      '<button type="button" class="sheet-grip" aria-label="调整面板高度"><b></b></button>'+
      '<div class="sheet-head"><div class="sheet-title">'+symbol('chevron-left','返回助手','editor-back')+icon('sparkles')+'<h1>这次想怎么走？</h1><span class="trip-glance"></span></div>'+
        '<div class="head-actions">'+symbol('plus','新对话','start-over')+symbol('clock','最近对话','recent')+symbol('chevron-down','收起面板','minimize')+'</div></div>'+
      '<div class="sheet-scroll"><div class="editor"></div><div class="task-output"></div></div>'+
      '<form id="plan-start" class="composer">'+
        '<div class="place-refs"></div><div class="write-box">'+
        '<textarea aria-label="出行需求" name="text" maxlength="600" rows="1" placeholder="说说你的目的地和出行需求…" required></textarea>'+
        '<div class="compose-bar">'+symbol('map-pin-plus','地图选点','choose-pin')+
        '<button class="mode" type="button">'+icon('settings-2')+'<span>出行方式</span>'+icon('chevron-down')+'</button>'+
        '<span class="model-note"></span><button class="send" type="submit" title="帮我规划" aria-label="帮我规划">'+icon('arrow-up')+'</button></div>'+
        '</div><div class="mode-menu" hidden></div></form></section>'+
      '<button class="assistant-bubble" aria-label="展开路克助手">'+icon('sparkles')+'路克助手</button>';
  const $=s=>card.querySelector(s);
  const form=$('#plan-start'),input=form.elements.text,output=$('.task-output'),editor=$('.editor'),panel=$('.assistant');
  const scroll=$('.sheet-scroll'),sync=document.querySelector('.plan-sync'),title=$('.sheet-title h1');
  const sheet=createSheet(panel);
  let selected=read('plan.selected',''),job,signature='',list=[],syncing=null,online=false,lastSync='';
  let dispose,expiration,mode='',ref='',draftKey='plan.agent.input',view='',savedTrip,savedTripDay,savedVersion,routeForm;
  const browse=explorer(card,{sheet,notify,reference,openEditor,pointChanged:renderPoints});
  let referencedPlace;
  function setWorkflow(workflow){
    const shortcut=workflow==='multi'?'route':workflow==='ev'?'charge':workflow;
    for(const b of card.querySelectorAll('[data-shortcut]'))b.setAttribute('aria-pressed',String(b.dataset.shortcut===shortcut));
    panel.dataset.workflow=workflow;
    title.textContent=titles[workflow]||(!job?'这次想怎么走？':active(job)?'正在规划…':'路克助手');
    if(!view && job?.direct && job.draft && workflow==='route')title.textContent='路线详情';
  }
  function resizeInput(){
    input.style.height='auto';
    input.style.height=Math.min(110,input.scrollHeight)+'px';
  }
  function setInput(value){
    input.value=value;resizeInput();
  }
  function focus(){panel.classList.remove('minimized');input.focus({preventScroll:true});}
  setInput(read(draftKey,''));
  input.oninput=()=>{if(view!=='meeting')save(draftKey,input.value);resizeInput();};
  input.onkeydown=e=>{
    if(e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229) {e.preventDefault();form.requestSubmit();}
  };
  function renderPoints(points=browse.fields().points || []){
    const chips=points.filter(p=>!isWaypoint(p.key)).map(p=>button((p.key==='origin'?'从 ':'到 ')+p.name+' ×',()=>{
      browse.clear(p.key);if(routeForm)routeForm.elements[p.key].value='';
    }));
    if(ref)chips.push(button(ref+' ×',()=>{ref='';renderPoints();}));
    $('.place-refs').replaceChildren(...chips);
  }
  function reference(value,place){
    ref=value;referencedPlace=place;renderPoints();focus();
  }
  function showMode(value){
    $('.mode span').textContent=value==='mixed'?'分程设置':travelLabels[value]||'出行方式';
    $('.mode-menu').hidden=true;
    $('.mode').setAttribute('aria-expanded','false');
    for(const b of $('.mode-menu').children)b.setAttribute('aria-pressed',String(b.dataset.mode===value));
  }
  function selectMode(value){
    mode=value;
    showMode(mode);
    if(routeForm && value)routeForm.setTravelMode(value);
  }
  for(const [value,image] of [['auto','sparkles'],['car','car'],['bus','tram-front'],['ride','bike'],['walk','footprints']]){
    const b=button(travelLabels[value],()=>{
      if(!view && job?.direct && job.draft && !active(job) && !input.value.trim()){
        const index=Number(output.dataset.choice??job.draft.recommendation);
        if(job.draft.options[index].ordered)openEditor('route',null,null,routeDraft(index));
        else{
          selectMode(value);
          if(value!==job.intent.mode)send('/'+job.id+'/revise',{rev:job.rev,fields:{mode:value,compare:false}});
          return;
        }
      }
      selectMode(value);
      if(!routeForm)focus();
    },'',image);
    b.dataset.mode=value;
    $('.mode-menu').append(b);
  }
  $('.mode').onclick=()=>{
    const menu=$('.mode-menu');menu.hidden=!menu.hidden;
    $('.mode').setAttribute('aria-expanded',String(!menu.hidden));
  };
  $('.choose-pin').onclick=()=>{browse.choose();if(sheet.level)sheet.snap(0);};
  function resetEditor(){
    if(view==='meeting'){
      input.placeholder=job?'继续提问，或调整这条路线…':'说说你的目的地和出行需求…';
      setInput(read(draftKey,''));
    }
    if(routeForm){browse.clearSuggestion();browse.reorderWaypoints([]);showMode(mode);}
    editor.replaceChildren();view='';routeForm=null;output.hidden=false;
    setWorkflow(workflowFor(job));
    $('.recent').classList.remove('active');
  }
  function startOver(){
    selected='new';save('plan.selected',selected);
    savedTrip=null;
    document.querySelector('#trip-view').hidden=true;
    browse.clear();browse.close();selectMode('');ref='';renderPoints();
    resetEditor();signature='';show(null);
    setInput('');save(draftKey,'');sheet.snap(0);panel.classList.remove('minimized');
  }
  $('.editor-back').onclick=()=>{
    browse.close();resetEditor();sheet.snap(job?1:0);
  };
  $('.start-over').onclick=startOver;
  $('.assistant-bubble').onclick=()=>{panel.classList.remove('minimized');sheet.snap(job?1:0);};
  $('.minimize').onclick=()=>{
    if(sheet.level)sheet.snap(0);
    else if(!job&&!view&&!$('.sheet-grip').offsetHeight)panel.classList.add('minimized');
    else {if(!job&&!view)openEditor('history');else sheet.snap(1);}
  };
  function openHistory(){
    title.textContent='最近对话';
    if(!list.length) {
      editor.innerHTML='<p class="empty">暂无历史对话。你可以从地图选点，或直接输入出行要求。</p>';
      return;
    }
    for(const j of list) {
      const row=button('',async()=>{
        if(j.engine==='archive'){startOver();setInput(j.text);focus();return;}
        selected=j.id;save('plan.selected',selected);resetEditor();
        try{const task=await api('/'+j.id);if(selected===j.id){signature='';show(task);sheet.snap(1);}}
        catch{notify('无法打开这次对话，请重试。');}
      },'conversation','clock');
      const text=document.createElement('span');text.textContent=j.text;
      const caption=document.createElement('small');caption.textContent=j.engine==='archive'?'已归档':'第 '+j.rev+' 版';
      row.append(text,caption);editor.append(row);
    }
  }
  $('.recent').onclick=()=>{if(view==='history'){resetEditor();sheet.snap(job?1:0);}else openEditor('history');};
  function routeDraft(index){
    const i=job.intent,option=job.draft?.options[index];
    const stops=option?.stops || (option && [
      {key:'origin',place:option.reports[0].person.place},
      ...option.reports[0].legs.slice(0,-1).map(l=>({key:'via',place:l.to,stay:l.stay??i.stay})),
      {key:'destination',place:option.place}
    ]);
    if(!stops)return {...i,points:Object.entries(i.locations||{}).filter(([k])=>isWaypoint(k)||['origin','destination'].includes(k))
      .map(([key,place])=>({...place,key}))};
    const points=stops.map(({key,place},n)=>({...place,key:n>0&&n<stops.length-1?waypointKey(n-1):key}));
    return {...i,points,waypoints:stops.slice(1,-1).map(s=>({name:s.place.name,stay:s.stay,rest:s.rest}))};
  }
  function openEditor(type,placed,place,initial){
    if(type==='home') {
      if(!document.querySelector('#trip-view').hidden)document.querySelector('[data-act=planner]').click();
      resetEditor();sheet.snap(0);return;
    }
    if(savedTrip)document.querySelector('[data-act=planner]').click();
    if(placed==='add' && !routeForm && !initial && job?.draft && !job.intent.meeting && !job.intent.ev){
      initial=routeDraft(Number(output.dataset.choice??job.draft.recommendation));
    }
    panel.classList.remove('minimized');
    if(!placed || !routeForm){
      resetEditor();output.hidden=true;view=type;
      setWorkflow(type);
      if(type==='history'){openHistory();$('.recent').classList.add('active');}
      else if(type==='meeting') {
        title.textContent='多人会合';
        editor.innerHTML=meetingForm([],true);
        const config=editor.querySelector('form');
        selectMode('');
        input.placeholder='补充会合时间或出行偏好（可选）';
        setInput('');
        config.onclick=e=>{
          editMembers(e);
          if(e.target.closest('[data-route=add-member]'))sheet.snap(2);
        };
        config.onsubmit=e=>{
          e.preventDefault();
          const fields=readConfig(config);
          if(fields.people.some(p=>!p.origin))return notify('请补全成员的出发地。');
          const request='为'+fields.people.map(p=>p.name+'（从'+p.origin+'出发）').join('、')+'推荐会合点和各自的交通方式。';
          const note=input.value.trim();
          if(note)fields.meetingNote=note;
          submit(request+note,fields,true);
        };
      } else {
        title.textContent='路线规划';
        if(initial){
          browse.clear();selectMode(initial.mode || 'car');
          for(const p of initial.points)browse.putPoint(p.key,p);
        }
        routeForm=routeEditor({browse,mode,initial,selectMode,showMode,notify,expand:()=>sheet.snap(2),
          plan:(text,fields)=>{
            const note=input.value.trim();
            submit(note?text+'。'+note:text,fields,true,!note);
          }});
        editor.append(routeForm);
        browse.suggestOrigin(routeForm.elements.origin);
      }
    }
    if(routeForm){
      if(placed==='add')routeForm.addWaypoint(place);
      for(const p of browse.fields().points||[])if(routeForm.elements[p.key])routeForm.elements[p.key].value=p.name;
    }
    sheet.snap(routeForm?.classList.contains('with-stops')?2:1);
    if(!placed)scroll.scrollTop=0;
  }

  function present(option,settings,handler,id){
    if(savedTrip)return {update(){},locate(){},destroy(){}};
    return browse.present(option,settings,handler,id);
  }
  function show(j) {
    const next=JSON.stringify(j);
    if(next===signature)return;
    const changed=j?.id!==job?.id,firstDraft=(!job?.draft&&!!j?.draft)||(!job?.places&&!!j?.places);
    job=j;signature=next;
    dispose?.();dispose=null;clearTimeout(expiration);
    if(changed) {resetEditor();ref='';browse.clear();selectMode('');}
    const editing=!!j && j.status!=='cancelled';
    const key=editing?'plan.edit.'+j.id:'plan.agent.input';
    if(draftKey!==key){draftKey=key;setInput(read(key,''));}
    input.placeholder=j?.places?'继续找地点，或说想去第几家…':editing?'继续提问，或调整这次规划…':'说说你的目的地和出行需求…';
    const action=editing?'提交调整':'帮我规划';
    $('.send').setAttribute('aria-label',action);$('.send').title=action;
    form.classList.toggle('plan-edit',editing);
    panel.classList.toggle('has-task',!!j);sheet.label();
    if(!view)setWorkflow(workflowFor(j));
    output.replaceChildren();delete output.dataset.choice;$('.trip-glance').textContent='';
    if(!j){if(!savedTrip)browse.reset();return;}
    if(!j.draft && !j.places && !j.preview && !savedTrip && !active(j))browse.reset();
    if(changed || firstDraft) {if(!view)sheet.reveal();scroll.scrollTop=0;}
    if(j.status==='blocked' && j.message.includes('余额不足'))notify('模型服务暂停，可用「路线」查询高德。');
    function missionAction(data,a='revise'){
      if(a==='adopt')return adopt(data?.index);
      if(a==='edit-route'){
        return openEditor('route',data.place?'add':null,data.place,routeDraft(data.index));
      }
      if(a==='delete'){
        if(confirm('删除这次规划对话？已保存的行程将保留。'))return send('/'+j.id,{},'DELETE');
        return;
      }
      if(data?.fields?.point?.type==='move'){
        const point=data.fields.point;
        return browse.resolvePin(point).then(resolved=>{
          if(job?.id===j.id && job.rev===j.rev)send('/'+j.id+'/'+a,{rev:j.rev,fields:{point:resolved}});
        });
      }
      return send('/'+j.id+'/'+a,{rev:j.rev,...data});
    }
    const render=()=>{
      dispose?.();
      dispose=renderMission(output,j,missionAction,{present,reference,browse:savedTrip?null:browse,glance:value=>{$('.trip-glance').textContent=value;},reveal:()=>{
        if(sheet.level===2 && $('.sheet-grip').offsetHeight && output.querySelector('.route-order,.assistant-places'))sheet.snap(1);
        else sheet.reveal();
        scroll.scrollTop=0;
      }});
    };
    render();
    if(j.choices?.length && !savedTrip)browse.choices(j.choices,p=>missionAction({location:p.location}));
    if(j.draft && !active(j))expiration=setTimeout(()=>{
      if(selected!==j.id || job?.rev!==j.rev)return;
      render();
      if(!document.hidden && !savedTrip && online)send('/'+j.id+'/refresh',{rev:j.rev});
    },Math.max(0,j.draft.expires-Date.now())+100);
  }
  async function resumePreviousRoute(id){
    await syncing;
    if(!await browse.shouldResumeRoute() || selected!=='new' || view || savedTrip || input.value || pending().length)return;
    selected=id;run();
  }
  async function refresh(){
    const data=await api('?brief=1');
    list=data.jobs;
    if(selected!=='new'&&!list.some(j=>j.id===selected && j.engine!=='archive'))selected=list.find(j=>j.engine!=='archive')?.id||'';
    let current=list.find(j=>j.id===selected);
    // A finished route stays in history while the home map locates the device.
    // Keep the planner usable even when the browser is waiting for permission.
    if(!signature && current?.status==='ready' && !pending().length && !read('plan.edit.'+selected,'')){
      const previous=selected;
      selected='new';current=null;
      resumePreviousRoute(previous);
    }
    if(!current)show(null);
    else if(!signature||job?.id!==current.id||active(job)||job.rev!==current.rev||job.status!==current.status){
      const detail=await api('/'+current.id);
      if(selected===detail.id)show(detail);
    }
    online=true;lastSync=stamp(Date.now());
    const issue=!data.model?'规划 Agent 未配置':!data.configured?'高德服务未配置':'';
    sync.textContent=issue||'规划 Agent · '+data.modelName+' · 高德地图';
    $('.model-note').textContent=issue;
  }
  function run() {
    if (syncing) return syncing;
    syncing=synchronize().finally(()=>{syncing=null;});
    return syncing;
  }
  const queueKey='rc.plan.pending';
  function pending() {
    const stored=JSON.parse(sessionStorage.getItem(queueKey) || '[]');
    return Array.isArray(stored)?stored:[stored];
  }
  function saveQueue(queue) {
    if(queue.length) sessionStorage.setItem(queueKey,JSON.stringify(queue));
    else sessionStorage.removeItem(queueKey);
  }
  async function synchronize() {
    let saved;
    try {
      if (!online) await refresh();
      while((saved=pending()[0])) {
        const j=await api(saved.path,{method:saved.method||'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(saved.data)});
        const rest=pending().slice(1);
        // Only rebase edits that were queued against this tab's own acknowledged revision.
        for(const op of rest) if(j.id && op.path.startsWith('/'+j.id+'/') && j.rev===saved.data.rev+1 && op.data.rev===saved.data.rev) op.data.rev=j.rev;
        saveQueue(rest);
        if(saved.data.text){
          const key=saved.path?'plan.edit.'+j.id:'plan.agent.input';
          if(read(key,'')===saved.original)save(key,'');
          if(input.value===saved.original && draftKey===key)setInput('');
          ref='';renderPoints();
        }
        if(j.deleted)startOver();
        if (j.id) {selected=j.id;save('plan.selected',selected);show(j);}
      }
      await refresh();
    } catch(e) {
      if (e.status && e.status<500) {
        const queue=pending();
        if(saved && saved.data.requestId===queue[0]?.data.requestId) saveQueue(queue.slice(1));
        notify(e.message);await refresh().catch(()=>{});
      }
      else {online=false;$('.model-note').textContent='连接中断，重连后继续';sync.textContent='连接中断。'+(lastSync?'上次同步 '+lastSync+'。':'')+'重连后继续。';}
    }
  }
  function send(path,data,method) {
    if(job && output.dataset.choice && path.startsWith('/'+job.id+'/')){
      data={...data,routeChoice:Number(output.dataset.choice)};
    }
    const queue=pending(),last=queue.at(-1);
    const signature=JSON.stringify([path,method,data]);
    if(!last || last.signature!==signature) {
      queue.push({path,method,signature,original:data.fields?.meeting?'':input.value,data:{...data,requestId:uid()}});
      saveQueue(queue);
    }
    return syncing?syncing.then(run):run();
  }

  async function submit(text,fields,newJob=false,direct=false){
    if(!text.trim())return;
    if(text.length>600)return notify('请将需求连同引用控制在 600 字以内。');
    const editing=!newJob && job && job.status!=='cancelled';
    const data={text,direct};
    if(!direct){
      if(form.hasAttribute('aria-busy'))return;
      const original=input.value,originView=view,conversation=selected;
      form.setAttribute('aria-busy','true');
      $('.send').disabled=true;
      try{data.mapContext=await browse.snapshot(ref?referencedPlace:null);}
      catch{notify('暂时无法读取地图位置，可输入出发地。');}
      finally{form.removeAttribute('aria-busy');$('.send').disabled=false;}
      if(input.value!==original || originView!==view || selected!==conversation)return;
    }
    if(fields && Object.keys(fields).length)data.fields=fields;
    if(editing)data.rev=job.rev;
    browse.close();resetEditor();sheet.snap(1);
    input.blur();
    send(editing?'/'+job.id+'/revise':'',data);
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(view==='meeting')return editor.querySelector('form').requestSubmit();
    const fields=browse.fields();
    if(routeForm){
      Object.assign(fields,routeForm.getRouteFields());
      if(fields.waypoints?.some(p=>!p.name))return notify('请填写或移除空白途经点。');
      // Form suggestions remain defaults when a user sends a free-form request.
      if(fields.points?.some(p=>p.key==='origin' && p.suggested)){
        fields.points=fields.points.filter(p=>!p.suggested);
        delete fields.origin;
      }
      if(!mode && !fields.legModes)delete fields.mode;
      if(!fields.origin)delete fields.origin;
      if(!fields.destination)delete fields.destination;
      if(!fields.waypoints?.length)delete fields.waypoints;
    }else if(mode && !job?.intent?.meeting)fields.mode=mode;
    submit((ref?'【'+ref+'】':'')+input.value.trim(),fields,!!routeForm);
  };
  async function adopt(index){
    try {
      const path='/'+job.id;
      const current=await api(path);
      if(current.id!==job?.id||current.rev!==job.rev||current.status!=='ready')throw Error('方案有更新，请查看新版本。');
      if(current.draft.expires<=Date.now())return send(path+'/refresh',{rev:current.rev});
      if((current.direct||current.draft.options[index]?.journey) && Number.isInteger(index)) {
        const option=current.draft.options[index];
        if(!option || option.unknown || option.reason)throw Error('请先确认可行的路线。');
        current.draft.recommendation=index;
      }
      await onAdopt(missionTrip(current));
    }catch(e){notify(e.message);}
  }
  document.addEventListener('click',e=>{
    if(!e.target.closest('.mode,.mode-menu') && !$('.mode-menu').hidden){
      $('.mode-menu').hidden=true;$('.mode').setAttribute('aria-expanded','false');
    }
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;
    if(!$('.mode-menu').hidden){$('.mode-menu').hidden=true;$('.mode').setAttribute('aria-expanded','false');return;}
    if(browse.searching){browse.close();return;}
    if(view){resetEditor();sheet.snap(job?1:0);}
    else if(sheet.level)sheet.snap(sheet.level-1);
  });
  run();
  let idleTicks=0;
  setInterval(()=>{
    if(!card.isConnected||document.hidden)return;
    if(active(job)||!online||++idleTicks>=8){idleTicks=0;run();}
  },2000);
  window.addEventListener('online',run);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)return;
    if(!savedTrip && job?.draft?.expires<=Date.now() && !active(job))send('/'+job.id+'/refresh',{rev:job.rev});
    else run();
  });
  return {card,focus,startOver,
    showSaved(trip,nodes,pick){
      if(savedTrip===trip && trip && savedTripDay===nodes && savedVersion===trip.version)return;
      savedTripDay=nodes;savedVersion=trip?.version;
      savedTrip=trip;
      if(!trip){signature='';show(job);return;}
      browse.close();
      if(job?.id && trip.id==='plan-'+job.id && trip.plannerRev===job.rev && trip.version===trip.adoptedVersion && trip.days[0].nodes===nodes && job.draft) {
        const option=job.draft.options[trip.routeChoice ?? job.draft.recommendation];
        browse.present(option,{readOnly:true,expired:job.draft.expires<=Date.now()},d=>{
          const idx=d.stopIndex??nodes.findIndex(n=>n.lng+','+n.lat===d.place?.location);
          if(idx!==-1)pick(idx);
        },'trip-'+trip.id);
      }else browse.saved(nodes,pick);
    }
  };
}
