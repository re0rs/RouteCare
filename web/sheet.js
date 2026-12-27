// The grip owns drag gestures. The content and the map scroll independently.
export function createSheet(panel) {
  const grip=panel.querySelector('.sheet-grip');
  const minimize=panel.querySelector('.minimize');
  const mobile=matchMedia('(max-width: 759px) and (orientation:portrait), (max-width:639px)');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const viewport=window.visualViewport;
  const sizes=['compact','half','full'];
  let level=0,drag,frame,animation;
  function label(){
    minimize.setAttribute('aria-label',level?'收起面板':mobile.matches||panel.matches('.has-task,:has(.editor:not(:empty))')?'展开面板':'最小化路克助手');
    minimize.title=minimize.getAttribute('aria-label');
  }
  mobile.addEventListener('change',label);
  function metrics(){
    const height=viewport?.height || innerHeight;
    const max=Math.max(156,height-86);
    const compact=panel.querySelector('.composer').offsetHeight+panel.querySelector('.sheet-head').offsetHeight+grip.offsetHeight+
      parseFloat(getComputedStyle(panel).paddingBottom);
    const route=panel.querySelector('.route-edit,.mode-switch,.task-output:not([hidden]) :is(.route-order,.assistant-places,.charge-fields:not([hidden]))');
    const short=route && height<=700 && innerWidth<=639;
    const meeting=panel.querySelector('.task-output:not([hidden]) .meeting-members');
    const meetingForm=panel.querySelector('.editor .meeting-form');
    const half=meeting || meetingForm?Math.max(meeting?346:486,Math.min(590,Math.round(height*.57))):
      short?Math.max(336,Math.round(height*.5)):panel.querySelector('.route-edit')?Math.max(448,Math.min(550,Math.round(height*.56))):
      Math.max(route?396:325,Math.min(550,Math.round(height*(route ? .53 : .46))));
    return [Math.min(max,compact),Math.min(max,Math.max(compact+48,half)),max];
  }
  function viewportChanged(){
    document.documentElement.style.setProperty('--view-h',(viewport?.height||innerHeight)+'px');
    document.documentElement.style.setProperty('--view-top',(viewport?.offsetTop||0)+'px');
    panel.style.removeProperty('transform');
    drag=null;
  }
  function snap(n,animate=true){
    const top=panel.getBoundingClientRect().top;
    animation?.cancel();
    cancelAnimationFrame(frame);
    panel.style.removeProperty('transform');
    panel.removeAttribute('data-dragging');
    level=Math.max(0,Math.min(2,n));
    panel.dataset.level=sizes[level];
    const expanded=level>0;
    grip.setAttribute('aria-expanded',expanded);
    label();
    const delta=top-panel.getBoundingClientRect().top;
    if(animate && !reduced.matches && delta && panel.animate) {
      animation=panel.animate([{transform:'translateY('+delta+'px)'},{transform:'translateY(0)'}],
        {duration:240,easing:'cubic-bezier(.2,.92,.25,1.04)'});
    }
  }
  function step(){snap(level===2?0:level+1);}
  grip.onkeydown=e=>{
    if(['ArrowUp','ArrowDown','Home','End'].includes(e.key)) {
      e.preventDefault();
      snap(e.key==='Home'?0:e.key==='End'?2:level+(e.key==='ArrowUp'?1:-1));
    }
  };
  grip.onclick=e=>{if(!e.detail)step();};
  grip.onpointerdown=e=>{
    if(e.button!==0 || drag) return;
    animation?.cancel();
    grip.setPointerCapture(e.pointerId);
    const heights=metrics();
    drag={pointer:e.pointerId,start:e.clientY,y:e.clientY,at:e.timeStamp,v:0,heights,height:panel.offsetHeight};
    panel.dataset.dragging='true';
  };
  grip.onpointermove=e=>{
    if(drag?.pointer!==e.pointerId) return;
    const d=drag,elapsed=e.timeStamp-d.at;
    if(elapsed>0) {d.v=.6*d.v+.4*(e.clientY-d.y)/elapsed;d.y=e.clientY;d.at=e.timeStamp;}
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{
      if(drag!==d)return;
      const dy=d.y-d.start;
      const clamped=Math.min(d.height-d.heights[0],Math.max(d.height-d.heights[2],dy));
      const over=dy-clamped;
      panel.style.transform='translateY('+(clamped+Math.sign(over)*Math.min(16,Math.abs(over)*.2))+'px)';
    });
  };
  grip.onpointerup=e=>{
    if(drag?.pointer!==e.pointerId) return;
    const d=drag;drag=null;
    if(Math.abs(e.clientY-d.start)<6) return step();
    const h=d.height+d.start-e.clientY;
    const closest=d.heights.reduce((a,x,n)=>Math.abs(x-h)<Math.abs(d.heights[a]-h)?n:a,0);
    snap(Math.abs(d.v)>.6 && e.timeStamp-d.at<100?level-Math.sign(d.v):closest);
  };
  grip.onpointercancel=()=>{drag=null;snap(level);};
  viewport?.addEventListener('resize',viewportChanged);
  viewport?.addEventListener('scroll',viewportChanged);
  window.addEventListener('resize',viewportChanged);
  reduced.onchange=()=>animation?.cancel();
  viewportChanged();snap(0,false);
  return {
    snap,label, get level(){return level;},
    reveal(){if(!level)snap(1);},
    padding(){
      const rect=panel.getBoundingClientRect();
      if(mobile.matches) {
        const zone=document.querySelector('.map-stage.searching .place-list');
        const margin=zone?.querySelector('.place-row')?52:28;
        if(panel.querySelector('.task-output:not([hidden]) .meeting-members') && level===1){
          return [innerHeight<=700?124:182,82,Math.min(rect.height+56,innerHeight-212),44];
        }
        return [Math.min(innerHeight*.4,(zone?.getBoundingClientRect().bottom||115)+36),82,Math.min(rect.height+margin,innerHeight*.57),32];
      }
      return [110,90,64,Math.min(rect.right+36,innerWidth*.52)];
    }
  };
}
