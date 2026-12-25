const colors={'畅通':'#13a267','缓行':'#e7a221','拥堵':'#e74b39','严重拥堵':'#942838','未知':'#87918f'};
const personColors=['#194c77','#654c97','#176959','#96601e','#4c5082','#2c7580'];
const toWorld=location=>{
  const [lng,lat]=location.split(',').map(Number);
  return [(lng+180)/360,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2];
};
function toLocation([x,y]) {
  return [(x*360-180).toFixed(6),(Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI).toFixed(6)].join(',');
}
function create(tag,cls,parent) {
  const el=document.createElement(tag);
  el.className=cls;parent.append(el);return el;
}
function control(parent,text,title,action) {
  const b=create('button','',parent);
  b.type='button';b.textContent=text;b.title=title;b.setAttribute('aria-label',title);b.onclick=action;
  return b;
}
function framing(coords,width,height) {
  const points=coords.map(toWorld);
  const extent=axis=>points.reduce(([lo,hi],p)=>[Math.min(lo,p[axis]),Math.max(hi,p[axis])],[Infinity,-Infinity]);
  const [west,east]=extent(0),[north,south]=extent(1);
  const scale=Math.min((width-108)/(east-west||.00005),(height-120)/(south-north||.00005));
  return {center:[(east+west)/2,(north+south)/2],zoom:Math.max(1,Math.min(16,Math.floor(Math.log2(scale/256))))};
}

// The basemap and all interactive overlays share the same Web Mercator viewport.
export function routeMap(root,option,settings,onPick) {
  const layer=create('div','rc-surface',root);
  const image=create('img','rc-basemap',layer);
  image.alt='';image.draggable=false;
  const canvas=create('canvas','rc-lines',layer);
  const pins=create('div','rc-pins',layer);
  const controller=create('div','rc-map-controls',root);
  const error=create('div','rc-map-error',root);
  const reports=option.reports;
  const segments=reports.flatMap(r=>r.legs);
  const live=segments.some(l=>l.mode==='car' && !l.forecast && !l.reference) && !settings.expired;
  let showTraffic=false;
  let size,zoom,center,frame,drag;
  let hit=[];
  const paths=segments.flatMap(l=>l.paths.flat());
  const coords=[option.place.location,...reports.map(r=>r.person.place.location),...paths];
  const xy=location=>{
    const [x,y]=toWorld(location);
    return [(x-center[0])*2**zoom*256+size.w/2,(y-center[1])*2**zoom*256+size.h/2];
  };
  function render(fit=false) {
    const w=Math.min(1024,root.clientWidth),h=Math.min(1024,root.clientHeight);
    if (w<140 || h<140) return;
    size={w,h};
    if (fit || !center) ({center,zoom}=framing(coords,w,h));
    const query=new URLSearchParams({location:toLocation(center),zoom,size:w+'*'+h,traffic:showTraffic?'1':'0'});
    if (image.dataset.query!==query.toString()) {
      image.dataset.query=query;
      image.style.visibility='hidden';
      image.onload=()=>{error.textContent='';image.style.visibility='visible';};
      image.onerror=()=>{error.textContent='底图加载失败 · 保留路线';};
      image.src='/api/basemap?'+query;
    }
    const ratio=Math.min(2,devicePixelRatio || 1);
    canvas.width=w*ratio;canvas.height=h*ratio;
    const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);
    ctx.lineCap='round';ctx.lineJoin='round';hit=[];
    function stroke(points,color,width,dash=[],detail) {
      if (points.length<2) return;
      const path=new Path2D();
      points.forEach((p,n)=>n ? path.lineTo(...xy(p)) : path.moveTo(...xy(p)));
      ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash);ctx.stroke(path);
      if(detail) hit.push({path,detail});
    }
    const ordered=reports.map((r,i)=>({r,i})).sort((a,b)=>Number(a.i===settings.focus)-Number(b.i===settings.focus));
    for (const {r,i} of ordered) {
      ctx.globalAlpha=settings.focus==null || i===settings.focus ? 1 : .28;
      if (settings.straight) {
        stroke([r.person.place.location,option.place.location],personColors[i],3,[7,6],{type:'member',index:i});
        continue;
      }
      for (const leg of r.legs) {
        const driving=leg.mode==='car';
        const dash=leg.forecast ? [9,5] : [];
        for(const path of leg.paths) {
          stroke(path,'#ffffff',9);
          stroke(path,driving ? colors['未知'] : personColors[i],6,dash,{type:'road',index:i,leg});
        }
        if (!settings.expired) for(const part of leg.traffic) {
          stroke(part.path,colors[part.status] || colors['未知'],6,dash,{type:'road',index:i,leg,part});
        }
      }
    }
    ctx.globalAlpha=1;
    pins.replaceChildren();
    function marker(place,text,type,detail,editable) {
      const [x,y]=xy(place.location);
      const pin=control(pins,text,place.name,()=>onPick(detail));
      pin.className='rc-pin '+type;
      if(editable && !settings.readOnly) pin.dataset.movable=editable;
      pin.style.left=x/w*100+'%';pin.style.top=y/h*100+'%';
      return pin;
    }
    const groups=[];
    for(const facility of settings.pois || []) {
      const [x,y]=xy(facility.location);
      const near=groups.find(g=>Math.hypot(g.x-x,g.y-y)<30);
      if(near) near.items.push(facility);
      else groups.push({x,y,items:[facility]});
    }
    for(const {items} of groups) {
      const p=items[0];
      const pin=marker(p,items.length>1 ? String(items.length) : p.tag.slice(0,1),'facility',{type:'poi',place:p});
      if(items.length>1) pin.onclick=()=>{center=toWorld(p.location);zoom=Math.min(17,zoom+2);render();onPick({type:'poi',place:p});};
    }
    reports.forEach((r,i)=>{
      const pin=marker(r.person.place,reports.length>1?r.person.name.slice(0,3):'起','origin',{type:'member',index:i},reports.length>1?'person'+i:'origin');
      pin.style.background=personColors[i];
      for(const l of r.legs) if(l.to.location!==option.place.location) {
        const charge=option.charging?.stops.some(c=>c.station.location===l.to.location);
        marker(l.to,charge?'充':'停','stopover',{type:'stop',place:l.to},charge?null:'via');
      }
    });
    marker(option.place,reports.length>1?'会合':'终','destination',{type:'end',place:option.place},'destination');
  }
  control(controller,'＋','放大地图',()=>{zoom=Math.min(17,zoom+1);render();});
  control(controller,'−','缩小地图',()=>{zoom=Math.max(1,zoom-1);render();});
  control(controller,'全程','显示全程',()=>render(true));
  if (live) control(controller,'路况','路网实时路况',e=>{
    showTraffic=!showTraffic;e.currentTarget.classList.toggle('enabled',showTraffic);render();
  });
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
    }
  };
  const observer=new ResizeObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>render());});
  observer.observe(root);
  render(true);
  return {update(values){Object.assign(settings,values);render();},
    destroy(){observer.disconnect();cancelAnimationFrame(frame);root.replaceChildren();}};
}
