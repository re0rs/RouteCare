import {framing,toLocation} from './viewport.js';
import {routeCoordinates,routeLines,routePins,canShowTraffic,decorateStop,decorateStation,mapButton} from './route-scene.js';
import {observePoiIcons,decoratePoi,layoutPoiLabels} from './poi.js';

let loading,failedAt=0,attempt=0;
export function loadMapSdk() {
  if(Date.now()-failedAt<60000) return Promise.reject(Error('地图脚本暂不可用'));
  if(!loading) loading=load().catch(error=>{loading=null;failedAt=Date.now();throw error;});
  return loading;
}
async function load() {
  const response=await fetch('/api/map-config',{signal:AbortSignal.timeout(4000)});
  if(!response.ok) throw Error('无法读取地图配置');
  const config=await response.json();
  if(!config.jsKey) return null;
  observePoiIcons();
  if(config.servicePath) window._AMapSecurityConfig={serviceHost:location.origin+config.servicePath};
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const callback='routecareMapReady'+(++attempt);
    const timer=setTimeout(()=>finish(false),10000);
    function finish(ok) {
      clearTimeout(timer);
      script.onerror=null;
      if(ok && window.AMap?.Map) {
        delete window[callback];resolve(window.AMap);
      } else {
        script.remove();
        // A slow request can still deliver its callback after the timeout.
        window[callback]=()=>{delete window[callback];};
        reject(Error('高德 JS 地图未加载'));
      }
    }
    window[callback]=()=>finish(true);
    script.onerror=()=>finish(false);
    script.async=true;
    script.src='https://webapi.amap.com/maps?'+new URLSearchParams({v:'2.0',key:config.jsKey,callback});
    document.head.append(script);
  });
}

const lngLat=location=>location.split(',').map(Number);
export function sdkRouteMap(A,root,option,settings,onPick,onFailure) {
  const surface=document.createElement('div');
  surface.className='rc-sdk-surface';root.append(surface);
  const controls=document.createElement('div');
  controls.className='rc-map-controls';root.append(controls);
  const map=new A.Map(surface,{viewMode:'2D',center:lngLat(option.place.location),zoom:settings.zoom??12,zooms:[3,18],
    isHotspot:!!settings.browse,resizeEnable:true,rotateEnable:false,pitchEnable:false,showIndoorMap:false});
  let lines=[],markers=[],fitTargets=[],traffic,disposed=false,ready=false,focusPoints;
  const timer=setTimeout(fail,10000);
  function fail() {
    if(disposed) return;
    failedAt=Date.now();
    // The owning renderer may still be finishing its constructor.
    queueMicrotask(()=>{if(!disposed) onFailure();});
  }
  function project(location) {
    const pixel=map.lngLatToContainer(lngLat(location));
    return [pixel.getX(),pixel.getY()];
  }
  // Keep pin gestures separate from map panning. A tap must not move a pin
  // to the pointer, which normally sits several pixels above its anchor.
  const handles=new WeakMap();
  let drag;
  surface.addEventListener('pointerdown',e=>{
    const pin=e.target.closest('.rc-pin');
    if(e.button!==0 || !handles.has(pin) || drag)return;
    e.preventDefault();e.stopPropagation();
    pin.setPointerCapture(e.pointerId);
    drag={pin,id:e.pointerId,x:e.clientX,y:e.clientY,...handles.get(pin)};
  },true);
  for(const type of ['touchstart','mousedown']){
    surface.addEventListener(type,e=>{
      if(handles.has(e.target.closest('.rc-pin')))e.stopPropagation();
    },true);
  }
  surface.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId)return;
    e.stopPropagation();
    drag.pin.style.translate=(e.clientX-drag.x)+'px '+(e.clientY-drag.y)+'px';
  },true);
  const endDrag=e=>{
    if(drag?.id!==e.pointerId)return;
    e.stopPropagation();
    const {pin,x,y,spec,pick}=drag;
    drag=null;
    pin.style.translate='';
    if(e.type!=='pointerup')return;
    const dx=e.clientX-x,dy=e.clientY-y;
    ignoreClickUntil=performance.now()+350;
    if(Math.hypot(dx,dy)<6)return pick();
    const [u,v]=project(spec.place.location);
    const point=map.containerToLngLat(new A.Pixel(u+dx,v+dy));
    onPick({type:'move',key:spec.editable,location:point.getLng().toFixed(6)+','+point.getLat().toFixed(6)});
  };
  for(const type of ['pointerup','pointercancel','lostpointercapture'])surface.addEventListener(type,endDrag,true);
  function drawPins() {
    if(markers.length) map.remove(markers);
    markers=[];fitTargets=[];
    for(const spec of routePins(option,settings,project)) {
      const content=document.createElement('button');
      content.className='rc-pin rc-sdk-pin '+spec.type;
      const selected=spec.place.location===settings.selectedLocation;
      content.classList.toggle('rc-picked',selected);
      content.type='button';content.title=spec.place.name;content.setAttribute('aria-label',spec.place.name);content.textContent=spec.text;
      if(spec.type==='facility')decoratePoi(content,spec);
      if(spec.type==='station')decorateStation(content,spec);
      if(spec.offset)decorateStop(content,spec);
      if(spec.color) content.style.background=spec.color;
      const position=lngLat(spec.place.location);
      const draggable=Boolean(spec.editable && !settings.readOnly);
      const handle=draggable && settings.shell && map.containerToLngLat && A.Pixel && content.setPointerCapture;
      const marker=new A.Marker({position,content,draggable:draggable && !handle,title:spec.title||spec.place.name,anchor:spec.centered || spec.type==='facility'?'center':'bottom-center',
        bubble:false,zIndex:selected?120:spec.type==='station'?105:spec.type==='facility'?100:110});
      let suppressUntil=0;
      const pick=()=>{
        if(performance.now()<suppressUntil)return;
        suppressUntil=performance.now()+250;
        if(spec.cluster && map.getZoom()<17) {map.setZoomAndCenter(Math.min(18,map.getZoom()+2),position);return;}
        onPick(spec.detail);
      };
      if(handle)handles.set(content,{spec,pick});
      else marker.on('click',pick);
      content.onkeydown=e=>{if(e.key==='Enter' || e.key===' ') {e.preventDefault();pick();}};
      if(draggable && !handle) marker.on('dragend',()=>{
        const p=marker.getPosition();
        // Some touch and mouse releases fire dragend even for a stationary marker.
        const moved=p.getLng().toFixed(6)+','+p.getLat().toFixed(6);
        const [x,y]=project(spec.place.location),[u,v]=project(moved);
        if(Math.hypot(u-x,v-y)<5){
          marker.setPosition?.(position);
          return pick();
        }
        suppressUntil=performance.now()+350;
        marker.setPosition?.(position);
        onPick({type:'move',key:spec.editable,location:moved});
      });
      markers.push(marker);
      if(spec.type!=='facility') fitTargets.push(marker);
    }
    if(markers.length) map.add(markers);
    layoutPoiLabels(root);
  }
  function draw() {
    if(lines.length) map.remove(lines);
    lines=routeLines(option,settings).map(spec=>{
      const poly=new A.Polyline({path:spec.points.map(lngLat),strokeColor:spec.color,strokeWeight:spec.width,
        strokeOpacity:spec.opacity,strokeStyle:spec.dash.length?'dashed':'solid',strokeDasharray:spec.dash.length?spec.dash:undefined,
        showDir:!!(spec.direction || spec.detail?.part),lineJoin:'round',lineCap:'round',bubble:false,zIndex:spec.z});
      if(spec.detail) poly.on('click',()=>onPick(spec.detail));
      return poly;
    });
    if(lines.length) map.add(lines);
    drawPins();
  }
  const instant=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const padding=()=>settings.padding?.() || [55,48,45,48];
  const fit=()=>{
    if(settings.padding) {
      const routes=[option,...(settings.alternatives||[]).map(a=>a.option)];
      if(settings.original)routes.push(settings.original);
      return locate(routes.flatMap(routeCoordinates));
    }
    if(lines.length || fitTargets.length) map.setFitView([...lines,...fitTargets],instant(),padding(),16);
  };
  function locate(points) {
    focusPoints=points;
    if(!ready || disposed || !points.length) return;
    if(settings.padding && root.clientWidth && root.clientHeight){
      const {zoom,center}=framing(points,root.clientWidth,root.clientHeight,padding(),true);
      return map.setZoomAndCenter(zoom,lngLat(toLocation(center)),instant(),260);
    }
    if(points.length===1) return map.setZoomAndCenter(16,lngLat(points[0]),instant(),280);
    const low=[180,90],high=[-180,-90];
    for(const coordinate of points) lngLat(coordinate).forEach((v,i)=>{
      low[i]=Math.min(low[i],v);high[i]=Math.max(high[i],v);
    });
    if(low[0]===high[0] && low[1]===high[1]) return map.setZoomAndCenter(16,low,instant(),280);
    map.setBounds(new A.Bounds(low,high),instant(),padding());
  }
  function refreshPins() {if(ready && !disposed && (option.ordered || option.reports.length>1 || settings.pois?.length || settings.results?.length ||
    option.reports.some(r=>r.legs.some(l=>l.segments?.length)))) drawPins();}
  function placeLabels(){if(!disposed)layoutPoiLabels(root);}
  function resize(){
    if(!disposed && !settings.browse && focusPoints)locate(focusPoints);
    placeLabels();
  }
  function complete() {
    if(ready || disposed) return;
    clearTimeout(timer);ready=true;
    root.dataset.provider='sdk';
    try{draw();if(focusPoints) locate(focusPoints);else if(!settings.browse) fit();}catch{fail();}
  }
  let hold,press,ignoreClickUntil=0;
  function cancelHold(){clearTimeout(hold);press=null;}
  function pickCoordinate(point,longPress=false){
    if(!point || disposed)return;
    if(longPress)ignoreClickUntil=performance.now()+550;
    onPick({type:'coordinate',longPress,location:[point.getLng(),point.getLat()].map(v=>v.toFixed(6)).join(',')});
  }
  function destroy() {
    cancelHold();
    disposed=true;clearTimeout(timer);
    map.off('complete',complete);map.off('error',fail);map.off('zoomend',refreshPins);
    map.off('moveend',placeLabels);map.off('resize',resize);
    if(traffic) map.remove(traffic);
    map.destroy();surface.remove();controls.remove();
  }
  let fitButton,toggle,satellite;
  function syncControls(){
    fitButton.hidden=!!settings.browse;
    toggle.hidden=!canShowTraffic(option,settings);
    if(toggle.hidden && toggle.classList.contains('enabled')) toggle.click();
  }
  try {
    if(settings.browse || settings.shell) {
      map.on('click',event=>{
        if(performance.now()>ignoreClickUntil)pickCoordinate(event.lnglat);
      });
      map.on('rightclick',event=>pickCoordinate(event.lnglat,true));
      surface.oncontextmenu=e=>e.preventDefault();
      surface.onpointerdown=e=>{
        cancelHold();
        if(e.pointerType==='mouse'||!e.isPrimary||e.target.closest('button,a')||!map.containerToLngLat)return;
        press={x:e.clientX,y:e.clientY};
        hold=setTimeout(()=>{
          const bounds=surface.getBoundingClientRect();
          const point=map.containerToLngLat(new A.Pixel(press.x-bounds.left,press.y-bounds.top));
          pickCoordinate(point,true);
          cancelHold();
        },450);
      };
      surface.onpointermove=e=>{
        if(press && Math.hypot(e.clientX-press.x,e.clientY-press.y)>8)cancelHold();
      };
      surface.onpointerup=surface.onpointercancel=surface.onpointerleave=cancelHold;
      map.on('hotspotclick',event=>{
        if(performance.now()<=ignoreClickUntil)return;
        if(event.lnglat) onPick({type:'poi',place:{id:event.id,name:event.name,location:event.lnglat.getLng()+','+event.lnglat.getLat()}});
      });
    }
    map.on('complete',complete);map.on('error',fail);map.on('zoomend',refreshPins);
    map.on('moveend',placeLabels);map.on('resize',resize);
    mapButton(controls,'＋','放大地图',()=>map.zoomIn());
    mapButton(controls,'−','缩小地图',()=>map.zoomOut());
    fitButton=mapButton(controls,'全程','显示全程',()=>{if(ready) fit();});
    fitButton.hidden=!!settings.browse;
    {
      toggle=mapButton(controls,'路况','路网实时路况',()=>{
        const enabled=toggle.classList.toggle('enabled');
        if(enabled) {traffic??=new A.TileLayer.Traffic({autoRefresh:true,interval:120});map.add(traffic);}
        else map.remove(traffic);
        toggle.setAttribute('aria-pressed',String(enabled));
      });
      toggle.setAttribute('aria-pressed','false');
      syncControls();
      if(settings.shell && A.TileLayer.Satellite) {
        const layers=mapButton(controls,'图层','卫星地图',()=>{
          const enabled=layers.classList.toggle('enabled');
          if(enabled) {satellite??=new A.TileLayer.Satellite();map.add(satellite);}
          else map.remove(satellite);
          layers.setAttribute('aria-pressed',String(enabled));
        });
        layers.setAttribute('aria-pressed','false');
      }
    }
  } catch(e) {destroy();throw e;}
  return {
    update(values={}){
      syncControls();
      if(ready && !disposed) {
        try {
          if(Object.keys(values).every(k=>['results','selectedLocation','pois','device'].includes(k))) drawPins();
          else draw();
        } catch{fail();}
      }
    },
    center(){
      const c=map.getCenter();
      return [c.getLng(),c.getLat()].map(x=>x.toFixed(6)).join(',');
    },
    locate,destroy
  };
}
