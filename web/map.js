import {point} from './model.js';
export function draw(canvas,nodes,sample,segments=null){
 if(!canvas)return;
 const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
 const dpr=window.devicePixelRatio||1;canvas.width=w*dpr;canvas.height=h*dpr;
 const c=canvas.getContext('2d');c.scale(dpr,dpr);c.fillStyle='#edf0df';c.fillRect(0,0,w,h);
 function path(pts,color,width=1){c.beginPath();pts.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));c.strokeStyle=color;c.lineWidth=width;c.lineJoin='round';c.lineCap='round';c.stroke();}
 if(sample){c.save();c.scale(w/520,h/300);
 for(let i=-8;i<28;i++){c.beginPath();c.moveTo(i*13,-10);c.bezierCurveTo(80+i*10,86,-45+i*11,160,i*11-35,315);c.strokeStyle=i%4===0?'#c4d1b5':'#dce3cc';c.lineWidth=2;c.stroke();}
 for(let i=0;i<15;i++){c.beginPath();c.moveTo(100+i*21,-10);c.bezierCurveTo(180+i*16,98,80+i*19,168,165+i*19,320);c.strokeStyle='#fffaf0';c.lineWidth=3;c.stroke();}
 for(let i=0;i<13;i++)path([[90,i*27],[235,i*22+26],[390,i*26+2],[520,i*24-15]],'#fffdf5',2);
 c.beginPath();c.moveTo(309,24);c.bezierCurveTo(375,24,375,67,338,110);c.bezierCurveTo(299,159,317,191,268,239);c.bezierCurveTo(208,303,174,263,204,219);c.bezierCurveTo(224,177,202,127,248,94);c.bezierCurveTo(281,70,262,38,309,24);c.fillStyle='#add8d8';c.fill();c.strokeStyle='#91c7c6';c.lineWidth=2;c.stroke();
 c.font='15px sans-serif';c.fillStyle='#609899';c.fillText('洱 海',255,155);c.fillStyle='#809774';c.fillText('苍 山',32,125);c.restore();}
 const illustration={n1:[.32,.81],n2:[.39,.55],n3:[.44,.32],n4:[.686,.17],n5:[.68,.39],n6:[.64,.61],n7:[.47,.94]};
 let pts=nodes.filter(point);if(!pts.length)return;
 const xs=pts.map(p=>p.lng),ys=pts.map(p=>p.lat);
 const extent=a=>a.reduce(([m,M],n)=>[Math.min(m,n),Math.max(M,n)],[Infinity,-Infinity]);
 const [left,right]=extent(xs),[bottom,top]=extent(ys);
 const xy=p=>sample&&illustration[p.id]?illustration[p.id].map((v,i)=>v*(i?h:w)):[40+(p.lng-left)/(right-left||1)*(w-100),40+(top-p.lat)/(top-bottom||1)*(h-80)];
 const routes=segments||[pts];for(const seg of routes){let coords=seg.map(xy);if(sample&&!segments&&coords.length>1){const expanded=[];coords.forEach(([x,y],i)=>{if(i){const [a,b]=coords[i-1];expanded.push([(a+x)/2,(b+y)/2-(Math.abs(x-a)>80?30:2)]);}expanded.push([x,y])});coords=expanded}path(coords,'#fffdf5',7);path(coords,'#418064',3.5);}
 if(segments){
  for(const seg of segments){const [x,y]=xy(seg.at(-1));c.beginPath();c.arc(x,y,4,0,Math.PI*2);c.fillStyle='#356d50';c.fill();}
  return;
 }
 pts.forEach((p,i)=>{const [x,y]=xy(p);c.beginPath();c.arc(x,y,9,0,Math.PI*2);c.fillStyle='#356d50';c.fill();c.strokeStyle='white';c.lineWidth=2;c.stroke();c.font='bold 10px sans-serif';c.textAlign='center';c.fillStyle='white';c.fillText(i+1,x,y+3);c.textAlign='left';c.font='bold 12px sans-serif';let tx=x+12;const tw=c.measureText(p.name).width;if(tx+tw>w)tx=x-tw-12;c.strokeStyle='#fbfcf1';c.lineWidth=4;c.strokeText(p.name,tx,y+4);c.fillStyle='#435a46';c.fillText(p.name,tx,y+4)});
}
