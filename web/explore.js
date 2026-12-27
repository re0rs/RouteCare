import {routeMap} from './route-map.js';
import {routeCoordinates} from './route-scene.js';
import {cachedPosition,currentPosition,validLocation as valid} from './position.js';
import {read,save} from './model.js';
import {button,icon,symbol} from './ui.js';
import {poiInfo,poiSymbol} from './poi.js';
import {placeRow,addressOf} from './place-results.js';
import {isWaypoint,waypointKey} from './itinerary.js';

const shortcut=(id,label,image)=>'<button type="button" data-shortcut="'+id+'">'+icon(image)+label+'</button>';

function fromPoi(p){
  const entrance=valid(p.navi?.entr_location);
  return {id:p.id,name:p.name,address:String(p.address||''),city:p.cityname,adcode:p.adcode,
    district:p.adname,type:p.type,typecode:p.typecode,distance:p.distance,
    location:entrance?p.navi.entr_location:p.location,entrance};
}

export function explorer(card,{sheet,notify,openEditor,reference,pointChanged}) {
  const root=card.querySelector('.map-stage');
  root.innerHTML='<div class="rc-map" aria-label="高德地图"></div>'+
    '<div class="search-zone"><form class="search-bar" role="search">'+
    '<button class="home-logo" type="button" aria-label="返回地图首页"><img src="assets/routecare.svg" alt="">路克</button>'+
    '<input type="search" autocomplete="off" maxlength="80" aria-label="搜索地点" placeholder="搜地点、地址或商圈" required>'+
    symbol('x','关闭搜索','clear-search')+'<button type="submit" aria-label="搜索">'+icon('search')+'</button></form>'+
    '<div class="place-list" aria-live="polite"></div>'+
    '<nav class="shortcuts" aria-label="出行快捷入口">'+shortcut('route','路线','route')+shortcut('nearby','附近','compass')+
    shortcut('meeting','会合','users')+shortcut('charge','充电','battery-charging')+'</nav></div>'+
    symbol('locate-fixed','定位到我的位置','gps')+
    '<button class="pick-notice" hidden>点地图选择位置 · 取消</button>';
  const $=s=>root.querySelector(s);
  const search=$('.search-bar'),query=search.querySelector('input'),list=$('.place-list'),canvas=$('.rc-map');
  const notice=$('.pick-notice');
  const last=read('map.center',null);
  let device=cachedPosition(),autoCenter=true,pendingPosition,atDevice=!!device;
  // Neither a search result nor the initial city can serve as a device position.
  const initial=device?.location || (valid(last)?last:'121.4932,31.2344');
  const empty={place:{location:initial},reports:[]};
  let request,selection,role,results=[],currentHandler,activeRoute,previousId,pinCallback,debounce,choiceHandler;
  function cancelSearch(){
    clearTimeout(debounce);request?.abort();
  }
  async function resolvePin(place){
    const location=place.location.split(',').map(v=>Number(v).toFixed(6)).join(',');
    if(place.id && !place.typecode){
      try{
        const res=await fetch('/api/place?'+new URLSearchParams({id:place.id}),{signal:AbortSignal.timeout(3000)});
        if(res.ok){
          const poi=await res.json();
          if(poi.id===place.id && poi.name && valid(poi.location))return fromPoi(poi);
        }
      }catch{/* A native hotspot can still be selected by its map coordinates. */}
    }
    try {
      const res=await fetch('/api/reverse?'+new URLSearchParams({location}),{signal:AbortSignal.timeout(4200)});
      if(res.ok){
        const data=await res.json();
        return {...place,...data,location,name:place.name || data.address || '地图选点'};
      }
    } catch{}
    return {...place,location,name:place.name||'地图选点'};
  }
  async function pickPin(place){
    cancelSearch();
    const control=request=new AbortController();
    root.classList.add('searching');
    list.textContent='正在查询地址…';
    notice.hidden=true;
    const pin=await resolvePin(place);
    if(control.signal.aborted)return;
    results=[];
    if(role)setPlace(pin,role);else detail(pin);
    if(!pin.adcode)notify('暂时无法解析地址，已保留坐标。公交查询请使用地点搜索。');
  }
  const map=routeMap(canvas,{...empty},{shell:true,browse:true,readOnly:true,zoom:device?16:14,device,padding:sheet.padding},onMapPick);
  let mapInteracted=false;
  function leavePosition(){autoCenter=false;atDevice=false;}
  for(const event of ['pointerdown','wheel','keydown']){
    canvas.addEventListener(event,()=>{mapInteracted=true;leavePosition();},{capture:true,passive:true});
  }
  query.addEventListener('input',()=>{autoCenter=false;});
  const locations={};
  let assistantSearch;
  async function snapshot(referenced){
    const selected=referenced || selection || assistantSearch?.selected;
    // A default viewport (or the last map viewed) is not the user's search center.
    const mapPoint=mapInteracted?{location:map.center()}:undefined;
    // Wait briefly for the existing startup request. Never trigger another permission prompt here.
    if(pendingPosition){
      let timer;
      try{await Promise.race([pendingPosition,new Promise(done=>{timer=setTimeout(done,1800);})]);}
      finally{clearTimeout(timer);}
    }
    return {device,selected,map:mapPoint};
  }
  function showPlaces({items,center},pick){
    leavePosition();
    activeRoute=null;previousId=null;currentHandler=null;choiceHandler=null;
    canvas.setAttribute('aria-label','附近地点地图');
    const pins=items.map((place,n)=>({...place,result:true,assistantIndex:n}));
    const scene=assistantSearch={pins,pick};
    map.scene(empty,{browse:true,readOnly:true,device:null,results:pins});
    map.locate([center.location,...pins.map(p=>p.location)]);
    return {
      select(index){
        const place=items[index];
        scene.selected=place;
        map.update({selectedLocation:place.location,results:pins});
        map.locate([place.location]);
      },
      destroy(){if(assistantSearch===scene)assistantSearch=null;}
    };
  }
  function updatePoints(){
    pointChanged(Object.values(locations));
  }
  function clearResults(){
    cancelSearch();results=[];choiceHandler=null;
    list.replaceChildren();map.update({results:assistantSearch?.pins||[],selectedLocation:assistantSearch?.selected?.location||null});
    query.value='';selection=null;
    root.classList.remove('searching');
  }
  function close() {
    clearResults();role=null;query.placeholder='搜地点、地址或商圈';
    notice.hidden=true;query.blur();
  }
  function drawPoints(){
    updatePoints();
    if(!activeRoute && !assistantSearch && !root.classList.contains('searching'))map.update({results:Object.values(locations).map(p=>({
      ...p,tag:isWaypoint(p.key)?String(Number(p.key.slice(3))+1):p.key==='origin'?'起':'终',
      result:true,marker:isWaypoint(p.key)?'stopover':p.key
    }))});
  }
  function putPoint(key,place){
    locations[key]={...place,key};
    drawPoints();
  }
  function setPlace(place,key){
    close();putPoint(key,place);
    openEditor('route',key);
  }
  function detail(place) {
    if(!valid(place.location))return;
    leavePosition();
    cancelSearch();selection=place;
    if(sheet.level && matchMedia('(max-width:759px)').matches)sheet.snap(0);
    const label=document.createElement('h2'),address=document.createElement('p');
    label.textContent=place.name;
    address.textContent=[place.cached?new Date(place.at).toLocaleString('zh-CN'):'',place.entrance?'导航入口':'',addressOf(place)].filter(Boolean).join(' ') || place.location;
    const tools=document.createElement('div');
    tools.className='place-actions';
    tools.append(button('从这里出发',()=>setPlace(place,'origin'),'outline'),
      button('去这里',()=>setPlace(place,'destination'),'primary'),
      button('问路克',()=>{close();reference(place.name,place);},'quiet','sparkles'));
    const back=button('',()=>results.length?showResults():close(),'symbol',results.length?'chevron-left':'x');
    back.setAttribute('aria-label',results.length?'返回结果':'关闭地点');
    const head=document.createElement('div');head.className='place-title';head.append(back);
    if(place.type || place.typecode)head.append(poiSymbol(place));
    head.append(label);
    const more=document.createElement('div');more.className='place-more';
    more.append(button('加途经点',()=>{close();openEditor('route','add',place);},'quiet'),button('搜周边',()=>nearby(place),'quiet'),button('复制坐标',async()=>{
      try{await navigator.clipboard.writeText(place.location);notify('已复制坐标');}catch{notify(place.location);}
    },'quiet'));
    list.replaceChildren(head,address,tools,more);list.scrollTop=0;
    const {summary}=poiInfo(place);
    if(summary){
      const meta=document.createElement('small');
      meta.className='place-meta';meta.textContent=summary;
      head.after(meta);
    }
    root.classList.add('searching');
    map.update({selectedLocation:place.location,results:[{...place,result:true,marker:null}]});
    map.locate([place.location]);
  }
  function onMapPick(item){
    const assistantPlace=item.place||item.group?.[0];
    if(assistantSearch && assistantPlace?.assistantIndex!=null){
      if(role)return setPlace(assistantPlace,role);
      return assistantSearch.pick(assistantPlace.assistantIndex);
    }
    if(item.type==='results')return showResults(item.group);
    if(item.type==='device')return pickPin(item.place);
    if(item.type==='result' && item.place.choice && choiceHandler)return choiceHandler(item.place);
    if(item.type==='poi' && !item.place?.tag)return pickPin(item.place);
    if(item.type==='result') {
      if(role)return setPlace(item.place,role);
      detail(item.place);return;
    }
    if(item.type==='coordinate'){
      if(role || !notice.hidden || item.longPress)return pickPin({location:item.location});
      if(list.childElementCount || query.value) close();
      else if(sheet.level>0 && matchMedia('(max-width:759px)').matches)sheet.snap(0);
      return;
    }
    if(item.type==='saved'){pinCallback?.(item.index);return;}
    if(item.type==='poi' && item.place?.saved!=null) {pinCallback?.(item.place.saved);return;}
    currentHandler?.(item);
  }
  function showResults(visible=results){
    leavePosition();
    selection=null;
    const rows=visible.map(p=>placeRow(p,()=>{
      save('map.center',p.location);
      if(role)setPlace(p,role);
      else detail(p);
    }));
    if(visible!==results)rows.unshift(button('全部结果 · 此处有 '+visible.length+' 个地点',()=>showResults(),'cluster-back','chevron-left'));
    list.replaceChildren(...rows);list.scrollTop=0;
    map.update({results:visible,selectedLocation:null});
    if(!visible.length) list.textContent='没有找到地点，试试加上城市或区县。';
    else map.locate(visible.map(p=>p.location));
  }
  async function find(keywords,around=false) {
    autoCenter=false;
    request?.abort();
    clearTimeout(debounce);
    choiceHandler=null;
    const control=request=new AbortController();
    const endpoint=around?'around':'search';
    const params={keywords};
    if(around) {
      params.location=selection?.location || (atDevice && device?.location) || map.center();
      if(!valid(params.location)) return notify('地图尚未就绪，请稍后重试。');
    }
    root.classList.add('searching');list.textContent='正在查找地点…';
    try {
      const r=await fetch('/api/'+endpoint+'?'+new URLSearchParams(params),{signal:control.signal});
      const data=await r.json();
      if(control.signal.aborted)return;
      if(!r.ok) throw Error(data.error || '检索失败');
      results=(data.pois||[]).filter(p=>p.name && valid(p.location)).slice(0,10).map(p=>({...fromPoi(p),result:true}));
      showResults();
    } catch(e) {
      if(!control.signal.aborted) list.replaceChildren('地点搜索失败，请检查网络。',button('重试',()=>find(keywords,around),'quiet'));
    }
  }
  function nearby(place){
    clearResults();selection=place;root.classList.add('searching');
    const title=document.createElement('h3');title.textContent=place?place.name+'附近':'在地图中心附近查找';
    const choices=document.createElement('div');choices.className='nearby-types';
    for(const k of ['餐饮','咖啡','停车场','卫生间','便利店','加油站']) {
      choices.append(button(k,()=>{query.value=k;find(k,true);}));
    }
    list.replaceChildren(title,choices);
  }
  function startPick(target){
    close();role=target;
    query.placeholder=isWaypoint(target)?'搜索途经点 '+(Number(target.slice(3))+1):target==='origin'?'搜索出发地':'搜索目的地';
    notice.hidden=false;
    query.focus();
    if(matchMedia('(max-width:759px)').matches)sheet.snap(0);
  }
  notice.onclick=close;
  $('.clear-search').onclick=close;
  $('.home-logo').onclick=()=>{close();openEditor('home');};
  search.onsubmit=e=>{e.preventDefault();query.blur();if(query.value.trim())find(query.value.trim());};
  query.oninput=e=>{
    cancelSearch();list.replaceChildren();
    const text=query.value.trim();
    root.classList.toggle('searching',!!text);
    if(!text){map.update({results:[],selectedLocation:null});return;}
    if(!e.isComposing)debounce=setTimeout(()=>find(text),210);
  };
  query.oncompositionend=()=>query.oninput({isComposing:false});
  query.onfocus=()=>{
    if(sheet.level && matchMedia('(max-width:759px)').matches)sheet.snap(0);
  };
  query.onkeydown=e=>{
    if(e.key==='Escape')close();
    if(e.key==='ArrowDown'){e.preventDefault();list.querySelector('button')?.focus();}
  };
  list.onkeydown=e=>{
    const row=e.target.closest('.place-row');
    if(!row)return;
    if(e.key==='ArrowDown')row.nextElementSibling?.focus();
    if(e.key==='ArrowUp')(row.previousElementSibling||query).focus();
  };
  $('.shortcuts').onclick=e=>{
    const type=e.target.closest('[data-shortcut]')?.dataset.shortcut;
    if(!type)return;
    close();
    if(type==='nearby')return nearby();
    if(type==='charge'){query.value='充电站';return find('充电站',true);}
    openEditor(type);
  };
  const gps=$('.gps');
  async function locateDevice(manual=false){
    if(manual)autoCenter=false;
    gps.setAttribute('aria-busy','true');
    pendingPosition??=currentPosition().catch(()=>cachedPosition()).finally(()=>{
      pendingPosition=null;
      gps.removeAttribute('aria-busy');
    });
    const fix=await pendingPosition;
    if(fix){
      device=fix;
      empty.place={location:fix.location};
      if(!activeRoute)map.update({device});
    }
    if(!manual && (!autoCenter || activeRoute || role || selection || choiceHandler))return;
    if(!fix){
      notify('暂时无法定位，可搜索或在地图上选点。');
      return;
    }
    atDevice=true;
    map.locate([fix.location]);
    if(fix.cached)notify('定位不可用，已使用上次定位');
    if(manual)await pickPin(fix);
  }
  gps.onclick=()=>locateDevice(true);
  locateDevice();
  function present(option,settings,handler,id){
    leavePosition();
    currentHandler=handler;activeRoute=option;
    canvas.setAttribute('aria-label','可交互路线地图');
    map.scene(option,{browse:false,readOnly:false,expired:false,...settings});
    if(previousId!==id) {
      const routes=[option,...(settings.alternatives||[]).map(a=>a.option)];
      map.locate(routes.flatMap(routeCoordinates));
    }
    previousId=id;
    return {locate:map.locate,update:map.update,destroy(){currentHandler=null;}};
  }
  function reset(){
    activeRoute=null;previousId=null;currentHandler=null;
    canvas.setAttribute('aria-label','高德地图');
    map.scene(empty,{browse:true,readOnly:true,expired:false,device});
    if(autoCenter && device)map.locate([device.location]);
  }
  return {
    present,reset,close,startPick,resolvePin,putPoint,snapshot,showPlaces,setPlace,
    reorderWaypoints(keys){
      const points=keys.map(key=>locations[key]);
      for(const key of Object.keys(locations))if(isWaypoint(key))delete locations[key];
      points.forEach((p,n)=>{if(p)locations[waypointKey(n)]={...p,key:waypointKey(n)};});
      drawPoints();
    },
    async shouldResumeRoute(){
      const fix=device || await pendingPosition;
      return !fix && autoCenter && !role && !selection && !choiceHandler;
    },
    async suggestOrigin(input){
      const fix=await (pendingPosition || device);
      if(!fix || !input.isConnected || input.value || input.dataset.edited || locations.origin || role==='origin'
        || locations.destination?.location===fix.location)return;
      const origin=locations.origin={...fix,key:'origin',suggested:true};
      input.value=fix.name;
      // Reverse-geocode only when a route is being edited. Transit needs a city code.
      const resolved=await resolvePin(fix);
      if(locations.origin===origin)Object.assign(origin,resolved);
    },
    clearSuggestion(){
      if(locations.origin?.suggested)delete locations.origin;
    },
    choices(places,choose){
      leavePosition();
      const pins=places.map((p,n)=>({...p,tag:String(n+1),result:true,choice:true}));
      choiceHandler=choose;
      map.update({results:pins});
      map.locate(pins.map(p=>p.location));
    },
    get searching(){return !notice.hidden || root.classList.contains('searching');},
    choose(){close();notice.hidden=false;},
    swap(){
      const {origin,destination}=locations;
      delete locations.origin;delete locations.destination;
      if(origin)locations.destination={...origin,key:'destination',suggested:false};
      if(destination)locations.origin={...destination,key:'origin'};
      drawPoints();
    },
    fields(){return Object.keys(locations).length?{points:Object.values(locations)}:{};},
    clear(key){for(const k of Object.keys(locations))if(!key||key===k)delete locations[k];drawPoints();},
    saved(nodes,select){
      leavePosition();
      pinCallback=select;
      const pins=nodes.map((p,n)=>({name:p.name,location:p.lng+','+p.lat,tag:String(n+1),saved:n})).filter(p=>valid(p.location));
      reset();map.update({pois:pins});
      if(pins.length)map.locate(pins.map(p=>p.location));
    }
  };
}
