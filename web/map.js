import {point} from './model.js';
export function draw(canvas,nodes,segments=null){
 if(!canvas)return;
 const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
 const dpr=window.devicePixelRatio||1;canvas.width=w*dpr;canvas.height=h*dpr;
 const c=canvas.getContext('2d');c.scale(dpr,dpr);c.fillStyle='#edf0df';c.fillRect(0,0,w,h);
 function path(pts,color,width=1){c.beginPath();pts.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));c.strokeStyle=color;c.lineWidth=width;c.lineJoin='round';c.lineCap='round';c.stroke();}
 let pts=nodes.filter(point);if(!pts.length)return;
 const xs=pts.map(p=>p.lng),ys=pts.map(p=>p.lat);
 const extent=a=>a.reduce(([m,M],n)=>[Math.min(m,n),Math.max(M,n)],[Infinity,-Infinity]);
 const [left,right]=extent(xs),[bottom,top]=extent(ys);
 const xy=p=>[40+(p.lng-left)/(right-left||1)*(w-100),40+(top-p.lat)/(top-bottom||1)*(h-80)];
 if(segments)for(const seg of segments){const coords=seg.map(xy);path(coords,'#fff',7);path(coords,'#155EEF',3.5);}
 if(segments){
  for(const seg of segments){const [x,y]=xy(seg.at(-1));c.beginPath();c.arc(x,y,4,0,Math.PI*2);c.fillStyle='#356d50';c.fill();}
  return;
 }
 pts.forEach((p,i)=>{const [x,y]=xy(p);c.beginPath();c.arc(x,y,9,0,Math.PI*2);c.fillStyle='#356d50';c.fill();c.strokeStyle='white';c.lineWidth=2;c.stroke();c.font='bold 10px sans-serif';c.textAlign='center';c.fillStyle='white';c.fillText(i+1,x,y+3);c.textAlign='left';c.font='bold 12px sans-serif';let tx=x+12;const tw=c.measureText(p.name).width;if(tx+tw>w)tx=x-tw-12;c.strokeStyle='#fbfcf1';c.lineWidth=4;c.strokeText(p.name,tx,y+4);c.fillStyle='#435a46';c.fillText(p.name,tx,y+4)});
}
