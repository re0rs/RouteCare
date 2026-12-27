// Display taxonomy only. AMap assigns the category, independent of the query or POI name.
// https://lbs.amap.com/api/webservice/download
// The standard JS map's icons_1 sheet uses eight columns of 64 px cells.
const categories=[
  // Cell, AMap category prefixes, short label, offline symbol
  [34,'05 0502 0504','餐饮','meal'],[35,'0501','中餐厅','meal'],[37,'050117','火锅店','meal'],
  [39,'0503','快餐厅','meal'],[36,'0505','咖啡厅','cup'],[38,'0506','茶艺馆','cup'],
  [41,'0507 0509','甜品饮品','cup'],[40,'0508','糕饼店','meal'],
  [15,'06','购物','bag'],[17,'0601','商场','bag'],[26,'0602','便利店','bag'],
  [16,'0604','超市','bag'],[18,'0611','服装','bag'],[20,'0614','美妆','bag'],
  [83,'01 02 03 0109 1511','汽车服务','car'],[96,'0101','加油站','fuel'],
  [97,'0103','加气站','fuel'],[98,'0111 0730','充电站','bolt'],[84,'1509','停车场','parking'],
  [89,'1501','机场','plane'],[90,'1502 1505 1506','轨道交通','tram-front'],
  [91,'1503 1512','码头','ship'],[94,'1504 1507 1508','公交车站','tram-front'],
  [80,'99','出入口','navigation'],[87,'2003','公共厕所','wc'],[78,'0703','售票处','flag'],
  [75,'0711','美容美发','sparkles'],[69,'0713','摄影','camera'],[72,'0715','洗衣店','circle-dot'],
  [14,'08','运动休闲','activity'],[13,'080104','篮球场','activity'],[27,'0803','娱乐','sparkles'],
  [29,'080302','KTV','sparkles'],[33,'080304','酒吧','cup'],[28,'0806','影剧院','circle-play'],
  [58,'09','医疗','cross'],[59,'0903','诊所','cross'],[61,'090202','口腔医院','cross'],
  [119,'0906','药店','cross'],[70,'0907 060502 061211','宠物','heart'],
  [25,'10 9801','住宿','bed'],[52,'11','景点','landmark'],[42,'1101','公园','trees'],
  [45,'110102','动物园','trees'],[44,'1902','自然地名','mountain'],[50,'12','商务住宅','map-pin'],
  [12,'17','公司企业','landmark'],[56,'13 16','机构','landmark'],[73,'1603','ATM','banknote'],
  [0,'14','科教文化','book-open'],[1,'1412 1414','学校','book-open'],[2,'1405','图书馆','book-open'],
  [57,'1401 1402 1404','展馆','landmark'],[7,'1413','科研机构','book-open']
];
const byCode=new Map(),byType=new Map();
for(const entry of categories){
  for(const code of entry[1].split(' '))byCode.set(code,entry);
  byType.set(entry[2],entry);
}
for(const [type,code] of Object.entries({'餐饮服务':'05','冷饮店':'0507','甜品店':'0509','购物服务':'06',
  '超级市场':'0604','住宿服务':'10','医疗保健服务':'09','风景名胜':'11','公园广场':'1101',
  '地铁站':'1505','火车站':'1502','银行':'16','宾馆酒店':'10','便民商店/便利店':'0602'}))byType.set(type,byCode.get(code));

function category(place){
  const code=String(place.typecode || '').split('|')[0];
  for(const size of [6,4,2]){
    const entry=byCode.get(code.slice(0,size));
    if(entry)return entry;
  }
  for(const type of String(place.type || '').split('|')[0].split(';').reverse()){
    if(byType.has(type))return byType.get(type);
  }
  return [107,'','','map-pin'];
}

export function poiInfo(place){
  const type=String(place.type || '').split('|')[0].split(';');
  const label=type[1] && !type[1].includes('相关') ? type[1] : category(place)[2] || type[0];
  const m=Number(place.distance);
  const distance=/^\d+(\.\d+)?$/.test(String(place.distance)) && Number.isFinite(m)
    ? m<1000?Math.round(m)+' 米':(m/1000).toFixed(1)+' 公里':'';
  return {label,distance,summary:[label,distance].filter(Boolean).join(' · ')};
}

// Reuse the exact sheet already requested by this map. No independent icon endpoint,
// stored keys or copied map assets. Other styles and offline maps retain local symbols.
let sheet,watching=false;
export function observePoiIcons(){
  if(watching || !window.PerformanceObserver)return;
  watching=true;
  const observer=new PerformanceObserver(list=>{
    const resource=list.getEntries().find(e=>/^https:\/\/o\d+\.amap\.com\/icon\/2\.0\.2\.\d+\/v1\/1_0_s\/icons_1\?/.test(e.name));
    if(!resource)return;
    observer.disconnect();
    const image=new Image();
    image.onload=()=>{
      if(image.naturalWidth!==512 || image.naturalHeight!==1024)return;
      sheet=image;
      document.querySelectorAll('.poi-symbol').forEach(paint);
    };
    image.src=resource.name;
  });
  observer.observe({type:'resource',buffered:true});
  setTimeout(()=>observer.disconnect(),30000);
}

function paint(symbol){
  const cell=Number(symbol.dataset.cell);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=48;
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  ctx.drawImage(sheet,cell%8*64+8,Math.floor(cell/8)*64+8,48,48,0,0,48,48);
  symbol.replaceChildren(canvas);
}

const paths={
  meal:'M3 3v6a3 3 0 0 0 6 0V3M6 3v18M19 21V3q-6 3-5 11h5',
  cup:'M3 9h14v5a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6zM17 10h2a3 3 0 0 1 0 6h-2M6 3v2m4-2v2m4-2v2',
  parking:'M8 21V3h5a5 5 0 0 1 0 10H8',bag:'M4 8h16l1 13H3zM8 10V6a4 4 0 0 1 8 0v4',
  cross:'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z',bed:'M3 4v16m0-5h18v5m0-5v-5H11v5M6 11h1',
  fuel:'M3 21V4h11v17M3 11h11m0 3h2q1 0 1 2v1a2 2 0 0 0 4 0V8l-3-3M2 21h13',
  wc:'M7 4h.1M17 4h.1M4 15l2-7h2l2 7H4m3 0v6M15 14V8h4v6m-2 0v7',
  banknote:'M2 5h20v14H2zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0'
};
export function poiSymbol(place){
  const [cell,,,icon]=category(place);
  const symbol=document.createElement('span');
  symbol.className='poi-symbol';
  symbol.dataset.cell=cell;
  symbol.setAttribute('aria-hidden','true');
  if(sheet)paint(symbol);
  else {
    const row=Math.floor(cell/8);
    symbol.style.background=cell===98?'#00a68c':row===4||cell===40||cell===41?'#ef7b10':
      row===2?'#ac55d1':cell===25?'#796aeb':row===5?'#36ac36':row===7||cell===119?'#ed526f':'#347bf0';
    if(paths[icon]){
      symbol.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[icon]+'"/></svg>';
    }else{
      const i=document.createElement('i');
      i.dataset.i=icon;i.style.setProperty('--icon','url(/icons/'+icon+'.svg)');
      symbol.append(i);
    }
  }
  return symbol;
}

// Map rebuilds pins on zoom. Keep links keyed to result objects, including clusters.
const linked=new WeakMap();
export function linkPoi(node,places,role){
  const peers=places.map(place=>{
    if(!linked.has(place))linked.set(place,{});
    const pair=linked.get(place);
    pair[role]=node;
    return pair;
  });
  const highlight=enabled=>{
    for(const pair of peers)pair[role==='pin'?'row':'pin']?.classList.toggle('highlight',enabled);
  };
  node.onmouseenter=node.onfocus=()=>highlight(true);
  node.onmouseleave=node.onblur=()=>highlight(false);
}

export function decoratePoi(button,{place,group}){
  const info=poiInfo(place);
  const name=document.createElement('span');
  name.className='poi-name';
  const selected=button.classList.contains('rc-picked');
  // The full name, including branch qualifiers, is available in the list and selected pin.
  const full=String(place.name || info.label || '地图选点');
  const short=full.replace(/[（(][^（）()]+[）)]$/u,'').trim();
  name.textContent=selected || !short?full:short;
  const label=document.createElement('span');
  label.className='poi-label';
  label.append(name);
  if(info.summary && selected){
    const meta=document.createElement('small');
    meta.textContent=info.summary;
    label.append(meta);
  }
  button.title=[place.name,info.summary,place.address].filter(Boolean).join(' · ');
  button.append(poiSymbol(place),label);
  if(place.result && !selected)linkPoi(button,group,'pin');
  if(group?.length>1){
    const count=document.createElement('span');
    count.className='poi-count';count.textContent=group.length;
    button.append(count);
    button.setAttribute('aria-label',place.name+'等 '+group.length+' 个地点');
  }
}

// Place labels around anchored icons. Read geometry together, then apply all sides in one frame.
const layouts=new WeakMap();
export function layoutPoiLabels(root){
  if(layouts.has(root))return;
  layouts.set(root,requestAnimationFrame(()=>{
    layouts.delete(root);
    const pins=[...root.querySelectorAll('.rc-pin.facility,.rc-pin.route-anchor,.rc-pin.station')];
    if(!pins.length)return;
    const frame=root.getBoundingClientRect();
    const panels=root.closest('.planner')?.querySelectorAll('.search-zone,.gps,.assistant,.pick-notice') || [];
    const obstacles=[...root.querySelectorAll('.rc-pin,.rc-map-controls,.amap-logo,.amap-copyright'),...panels,
      document.querySelector('.account')].filter(Boolean).map(el=>el.getBoundingClientRect()).filter(r=>r.width);
    const items=pins.map(pin=>{
      const rect=pin.getBoundingClientRect(),label=pin.querySelector('.poi-label');
      return {pin,rect,w:label.offsetWidth,h:label.offsetHeight,selected:pin.classList.contains('rc-picked')};
    }).sort((a,b)=>b.selected-a.selected);
    for(const {pin,rect,w,h,selected} of items){
      const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
      const options=[['right',rect.right+5,y-h/2],['left',rect.left-w-5,y-h/2],
        ['top',x-w/2,rect.top-h-6],['bottom',x-w/2,rect.bottom+6]];
      let side='';
      for(const [dir,left,top] of options){
        const right=left+w,bottom=top+h;
        if(left<frame.left+4 || right>frame.right-4 || top<frame.top+4 || bottom>frame.bottom-4)continue;
        if(obstacles.some(r=>left<r.right+3 && right>r.left-3 && top<r.bottom+3 && bottom>r.top-3))continue;
        obstacles.push({left,top,right,bottom});side=dir;break;
      }
      pin.dataset.side=side || (x>frame.right-w-15?'left':'right');
      pin.classList.toggle('quiet-label',!side && !selected);
    }
  }));
}
