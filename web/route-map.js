import {routeLines,routePins,routeCoordinates,canShowTraffic,decorateStop,decorateStation,mapButton as control} from './route-scene.js';
import {loadMapSdk,sdkRouteMap} from './sdk-map.js';
import {toWorld,toLocation,framing} from './viewport.js';
import {decoratePoi,layoutPoiLabels} from './poi.js';
function create(tag,cls,parent) {
  const el=document.createElement(tag);
  el.className=cls;parent.append(el);return el;
}

// The basemap and all interactive overlays share the same Web Mercator viewport.
function staticRouteMap(root,option,settings,onPick,reason) {
  const layer=create('div','rc-surface',root);
  const image=create('img','rc-basemap',layer);
  image.alt='';image.draggable=false;
  const canvas=create('canvas','rc-lines',layer);
  const pins=create('div','rc-pins',layer);
  const controller=create('div','rc-map-controls',root);
  const error=create('div','rc-map-error',root);
  root.dataset.provider='static';
  let showTraffic=false;
  let size,zoom,center,frame,drag;
  let hit=[];
  const coords=()=>routeCoordinates(option).concat(settings.original?routeCoordinates(settings.original):[]);
  const xy=location=>{
    const [x,y]=toWorld(location);
    return [(x-center[0])*2**zoom*256+size.w/2,(y-center[1])*2**zoom*256+size.h/2];
  };
  function frameRoute(points){
    const insets=settings.padding?.().map((px,n)=>px*(n%2?size.w/root.clientWidth:size.h/root.clientHeight));
    return framing(points,size.w,size.h,insets);
  }
  function render(fit=false) {
    const ratioScale=Math.min(1,1024/Math.max(root.clientWidth,root.clientHeight));
    const w=Math.round(root.clientWidth*ratioScale),h=Math.round(root.clientHeight*ratioScale);
    if (w<140 || h<140) return;
    size={w,h};
    if(settings.browse && !center) {
      center=toWorld(option.place.location);zoom=settings.zoom;
    } else if(fit || !center) ({center,zoom}=frameRoute(coords()));
    const query=new URLSearchParams({location:toLocation(center),zoom,size:w+'*'+h,traffic:showTraffic?'1':'0'});
    if (image.dataset.query!==query.toString()) {
      image.dataset.query=query;
      image.style.visibility='hidden';
      image.onload=()=>{error.textContent=reason;image.style.visibility='visible';};
      image.onerror=()=>{error.textContent=[reason,'底图加载失败 · 保留路线'].filter(Boolean).join(' · ');};
      image.src='/api/basemap?'+query;
    }
    const ratio=Math.min(2,devicePixelRatio || 1);
    canvas.width=w*ratio;canvas.height=h*ratio;
    const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);
    ctx.lineCap='round';ctx.lineJoin='round';hit=[];
    for(const {points,color,width,dash,detail,opacity,direction} of routeLines(option,settings)) {
      ctx.globalAlpha=opacity;
      const path=new Path2D();
      points.forEach((p,n)=>n ? path.lineTo(...xy(p)) : path.moveTo(...xy(p)));
      ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash);ctx.stroke(path);
      if(detail) hit.push({path,detail});
      if(direction || detail?.part) {
        let [x,y]=xy(points[0]),gap=28;
        for(let n=1;n<points.length;n++){
          const [u,v]=xy(points[n]),dx=u-x,dy=v-y,len=Math.hypot(dx,dy);
          while(gap<len){
            const a=x+dx*gap/len,b=y+dy*gap/len;
            gap+=72;
            if(a<0 || b<0 || a>w || b>h)continue;
            ctx.save();ctx.translate(a,b);ctx.rotate(Math.atan2(dy,dx));
            ctx.beginPath();ctx.moveTo(-3,-2.5);ctx.lineTo(1,0);ctx.lineTo(-3,2.5);
            ctx.lineWidth=1.5;ctx.strokeStyle='white';ctx.setLineDash([]);ctx.stroke();ctx.restore();
          }
          gap-=len;x=u;y=v;
        }
      }
    }
    ctx.globalAlpha=1;
    pins.replaceChildren();
    for(const spec of routePins(option,settings,xy)) {
      const [x,y]=xy(spec.place.location);
      const pin=control(pins,spec.text,spec.place.name,()=>{
        if(spec.cluster) {center=toWorld(spec.place.location);zoom=Math.min(17,zoom+2);render();}
        onPick(spec.detail);
      });
      pin.className='rc-pin '+spec.type;
      pin.classList.toggle('rc-picked',spec.place.location===settings.selectedLocation);
      if(spec.type==='facility')decoratePoi(pin,spec);
      if(spec.type==='station')decorateStation(pin,spec);
      if(spec.offset)decorateStop(pin,spec);
      if(spec.editable && !settings.readOnly) pin.dataset.movable=spec.editable;
      if(spec.color) pin.style.background=spec.color;
      pin.style.left=x/w*100+'%';pin.style.top=y/h*100+'%';
    }
    layoutPoiLabels(root);
  }
  control(controller,'＋','放大地图',()=>{zoom=Math.min(17,zoom+1);render();});
  control(controller,'−','缩小地图',()=>{zoom=Math.max(1,zoom-1);render();});
  const fitButton=control(controller,'全程','显示全程',()=>render(true));
  const traffic=control(controller,'路况','路网实时路况',e=>{
    showTraffic=!showTraffic;e.currentTarget.setAttribute('aria-pressed',String(showTraffic));e.currentTarget.classList.toggle('enabled',showTraffic);render();
  });
  function syncControls(){
    fitButton.hidden=!!settings.browse;
    traffic.hidden=!canShowTraffic(option,settings);
    if(traffic.hidden && showTraffic) traffic.click();
  }
  syncControls();
  layer.onpointerdown=e=>{
    if(e.button!==0 || drag) return;
    const pin=e.target.closest('.rc-pin');
    if(pin && !pin.dataset.movable) return;
    drag={x:e.clientX,y:e.clientY,pin,el:pin||layer,id:e.pointerId};
  };
  layer.onpointermove=e=>{
    if(drag?.id!==e.pointerId) return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved && Math.hypot(dx,dy)<6) return;
    drag.moved=true;drag.el.setPointerCapture(e.pointerId);
    drag.el.style.translate=dx+'px '+dy+'px';
  };
  layer.onpointercancel=()=>{if(drag) drag.el.style.translate='';drag=null;};
  layer.onpointerup=e=>{
    if(drag?.id!==e.pointerId) return;
    const {x,y,pin,el,moved}=drag;drag=null;el.style.translate='';
    if(moved) {
      const start=pin ? [center[0]+(parseFloat(pin.style.left)/100-.5)*size.w/(256*2**zoom),
        center[1]+(parseFloat(pin.style.top)/100-.5)*size.h/(256*2**zoom)] : center;
      const delta=(pin?1:-1)/(256*2**zoom);
      const target=[start[0]+(e.clientX-x)*delta*size.w/root.clientWidth,start[1]+(e.clientY-y)*delta*size.h/root.clientHeight];
      if(pin) {
        pin.onclick=null;
        onPick({type:'move',key:pin.dataset.movable,location:toLocation(target)});
      } else {center=target;render();}
    } else if(!pin) {
      const rect=canvas.getBoundingClientRect();
      const ctx=canvas.getContext('2d');
      ctx.lineWidth=18;ctx.setLineDash([]);
      const item=hit.findLast(({path})=>ctx.isPointInStroke(path,(e.clientX-rect.left)*canvas.width/rect.width,(e.clientY-rect.top)*canvas.height/rect.height));
      if(item) onPick(item.detail);
      else if(settings.browse || settings.shell) {
        const pixel=1/(256*2**zoom);
        const point=[center[0]+((e.clientX-rect.left)/rect.width-.5)*size.w*pixel,
          center[1]+((e.clientY-rect.top)/rect.height-.5)*size.h*pixel];
        onPick({type:'coordinate',location:toLocation(point)});
      }
    }
  };
  const observer=new ResizeObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>render(!!option.ordered));});
  observer.observe(root);
  render(true);
  return {update(values){Object.assign(settings,values);syncControls();render();},
    center(){return center && toLocation(center);},
    locate(points){
      if(!size || !points.length) return;
      ({center,zoom}=frameRoute(points));render();
    },
    destroy(){observer.disconnect();cancelAnimationFrame(frame);root.replaceChildren();}};
}


export function routeMap(root,option,settings,onPick) {
  let renderer,disposed=false,focusPoints;
  function fallback(reason='') {
    if(disposed) return;
    renderer?.destroy();
    root.replaceChildren();
    renderer=staticRouteMap(root,option,settings,onPick,reason);
    if(focusPoints) renderer.locate(focusPoints);
  }
  root.setAttribute('aria-busy','true');
  loadMapSdk().then(sdk=>{
    if(disposed) return;
    root.setAttribute('aria-busy','false');
    if(!sdk) return fallback(settings.browse?'高德静态底图':'');
    try {
      renderer=sdkRouteMap(sdk,root,option,settings,onPick,()=>fallback('交互地图加载失败，已切换底图'));
      if(focusPoints) renderer.locate(focusPoints);
    } catch {fallback('交互地图初始化失败，已切换底图');}
  }).catch(()=>{
    if(disposed) return;
    root.setAttribute('aria-busy','false');
    fallback('交互地图未加载，已切换底图');
  });
  return {
    scene(next,values){
      option.place=next.place;
      option.reports=next.reports;
      option.charging=next.charging;
      option.onward=next.onward;
      option.ordered=next.ordered;
      option.stops=next.stops;
      focusPoints=null;
      Object.assign(settings,{selectedPart:null,selectedLeg:null,selectedLocation:null,original:null,straight:false,focus:null,alternatives:[],pois:[],results:[]},values);
      renderer?.update({scene:true});
    },
    center(){return renderer?.center?.()||option.place.location;},
    update(values){Object.assign(settings,values);renderer?.update(values);},
    locate(points){focusPoints=points;renderer?.locate(points);},
    destroy(){disposed=true;renderer?.destroy();root.replaceChildren();}
  };
}
