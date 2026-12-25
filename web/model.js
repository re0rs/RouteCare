export const modes={car:'驾车',walk:'步行',ride:'骑行',bus:'公共交通',manual:'自定义交通'};
export const kinds={start:['起点','flag'],view:['风景','mountain'],culture:['人文','landmark'],charge:['补能','battery-charging'],stay:['住宿','armchair'],spot:['途经点','map-pin'],end:['终点','flag']};
export const uid=()=>crypto.randomUUID();
const node=(id,name,kind,lng,lat,time,note)=>({id,name,kind,lng,lat,time,note,mode:'car'});
export function example(){
 return {id:'dali-example',title:'洱海环湖之旅',area:'云南 · 大理',mode:'car',ev:true,sample:true,request:'开电车环洱海，沿途旅拍，看看白族古镇。',days:[
 {id:'d1',title:'古城与海西风光',nodes:[
 node('n1','大理古城','start',100.164,25.696,'09:00','从古城出发，向洱海西岸行驶。'),
 node('n2','磻溪村 S 湾','view',100.131,25.776,'10:00','沿湖慢行，拍摄湖湾与苍山倒影。'),
 node('n3','喜洲古镇','culture',100.128,25.85,'12:00','探访白族民居，留一段时间步行逛古镇。'),
 node('n4','双廊古镇','stay',100.196,25.912,'16:00','在东岸停留，等待傍晚的湖面光线。')]},
 {id:'d2',title:'海东山水与归程',nodes:[
 node('n5','鹿卧山','view',100.224,25.868,'09:00','从东岸眺望洱海。'),node('n6','小普陀','culture',100.241,25.814,'11:00','在岸边记录湖中小岛。'),node('n7','兴盛大桥','end',100.224,25.612,'16:30','沿海东返回大理市区。')]}]};
}
export function point(n){return n && Number.isFinite(n.lng)&&Number.isFinite(n.lat)&&Math.abs(n.lng)<=180&&Math.abs(n.lat)<=90}
export function normalize(t){
 if(!t||!Array.isArray(t.days)||!t.days.length||t.days.length>60||!t.days.every(d=>Array.isArray(d.nodes)&&d.nodes.length<=100)) throw Error('行程格式无效');
 const str=(v,l=100)=>String(v??'').slice(0,l);
 return {id:str(t.id)||uid(),title:str(t.title)||'新的行程',area:str(t.area),request:str(t.request,500),mode:t.mode in modes?t.mode:'car',ev:!!t.ev,sample:!!t.sample,days:t.days.map(d=>({id:str(d.id)||uid(),title:str(d.title),nodes:d.nodes.map(n=>({id:str(n.id)||uid(),name:str(n.name)||'未命名地点',kind:Object.hasOwn(kinds,n.kind)?n.kind:'spot',lng:point(n)?n.lng:null,lat:point(n)?n.lat:null,time:str(n.time,5),note:str(n.note,500),mode:Object.hasOwn(modes,n.mode)?n.mode:'car',poi:str(n.poi)}))}))};
}
export function navLink(n,mode='car'){
 const q=new URLSearchParams({to:point(n)?[n.lng,n.lat,n.name].join(','):n.name,mode:({walk:'walk',ride:'ride',bus:'bus'})[mode]||'car',src:'RouteCare',callnative:'1',coordinate:'gaode'});
 return point(n)?'https://uri.amap.com/navigation?'+q:'https://uri.amap.com/search?'+new URLSearchParams({keyword:n.name,src:'RouteCare',callnative:'1'});
}
export function read(key,fallback){try{return JSON.parse(localStorage.getItem('rc.'+key))??fallback}catch{return fallback}}
export function save(key,value){localStorage.setItem('rc.'+key,JSON.stringify(value))}
export function distance(a,b){const rad=Math.PI/180;const h=Math.sin((b.lat-a.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((b.lng-a.lng)*rad/2)**2;return 12742000*Math.asin(Math.sqrt(Math.min(1,h)))}
