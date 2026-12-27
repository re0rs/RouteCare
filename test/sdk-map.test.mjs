import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {mapConfig,proxySdk} from '../map-service.mjs';

// Emulate the SDK's event and overlay interfaces without contacting an account.
function fixtureSdk() {
  class Events {
    constructor(){this.events=new Map();}
    on(name,fn){this.events.set(name,fn);}
    off(name){this.events.delete(name);}
    emit(name){this.events.get(name)?.();}
  }
  class MapView extends Events {
    constructor(root,options) {
      super();this.root=root;this.overlays=new Set();this.zoom=12;this.fits=0;
      this.initial=options.center;this.cameras=[];
      window.maps.push(this);setTimeout(()=>this.emit('complete'),5);
    }
    add(items){if(items instanceof Traffic) {window.trafficMap=this;return;}for(const i of items) {this.overlays.add(i);if(i.content)this.root.append(i.content);}}
    remove(items){if(items instanceof Traffic) {window.trafficMap=null;return;}for(const i of items){this.overlays.delete(i);i.content?.remove();}}
    setFitView(){this.fits++;}
    containerToLngLat({x,y}){return {getLng:()=>x/10000,getLat:()=>y/10000};}
    getCenter(){
      const [lng,lat]=this.cameras.at(-1)||this.initial;
      return {getLng:()=>lng,getLat:()=>lat};
    }
    getZoom(){return this.zoom;}
    zoomIn(){this.zoom++;this.emit('zoomend');}
    zoomOut(){this.zoom--;this.emit('zoomend');}
    setZoomAndCenter(z,center){this.zoom=z;this.cameras.push(center);this.emit('zoomend');}
    setBounds(bounds){this.bounds=bounds;}
    lngLatToContainer([x,y]){return {getX:()=>x*10000,getY:()=>y*10000};}
    destroy(){this.destroyed=true;this.overlays.clear();}
  }
  class Marker extends Events {
    constructor(opts){super();Object.assign(this,opts);this.content.onclick=()=>this.emit('click');}
    getPosition(){return {getLng:()=>120.65,getLat:()=>31.32};}
  }
  class Polyline extends Events {constructor(opts){super();Object.assign(this,opts);}}
  class Traffic {}
  class Bounds {constructor(low,high){this.low=low;this.high=high;}}
  window.maps=[];
  window.AMap={Map:MapView,Marker,Polyline,Bounds,Pixel:class{constructor(x,y){this.x=x;this.y=y;}},TileLayer:{Traffic}};
  window.AMap.convertFrom=([lng,lat],source,done)=>{
    if(source!=='gps' || window.locationMode==='conversionError')return done('error',{});
    done('complete',{locations:[{getLng:()=>lng+.005,getLat:()=>lat+.003}]});
  };
}

test('JS 地图配置与代理只在上游请求中加入安全密钥',async t=>{
  const oldKey=process.env.AMAP_JS_KEY,oldCode=process.env.AMAP_JS_SECURITY_CODE;
  process.env.AMAP_JS_KEY='fixture-browser';process.env.AMAP_JS_SECURITY_CODE='fixture-private';
  t.after(()=>{
    for(const [key,previous] of [['AMAP_JS_KEY',oldKey],['AMAP_JS_SECURITY_CODE',oldCode]]) {
      if(previous===undefined) delete process.env[key];else process.env[key]=previous;
    }
  });
  const upstream=[];
  let respond=()=>new Response('fixture-result');
  const server=http.createServer(async(req,res)=>{
    const u=new URL(req.url,'http://fixture');
    if(u.pathname==='/api/map-config') return res.end(JSON.stringify(mapConfig()));
    try{await proxySdk(req,res,u,async url=>{upstream.push(url);return respond();});}
    catch(e){res.statusCode=e.status;res.end(e.message);}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  assert.deepEqual(await (await fetch(base+'/api/map-config')).json(),{jsKey:'fixture-browser',servicePath:'/_AMapService'});
  for(const [path,host] of [['/v3/log/init','restapi.amap.com'],['/v4/map/styles','webapi.amap.com']]) {
    const response=await fetch(base+'/_AMapService'+path+'?key=fixture-browser&styleid=test');
    assert.equal(await response.text(),'fixture-result');
    const target=upstream.at(-1);
    assert.equal(target.origin,'https://'+host);assert.equal(target.pathname,path);
    assert.equal(target.searchParams.get('jscode'),'fixture-private');assert.equal(target.searchParams.get('styleid'),'test');
  }
  await t.test('TEST-MAP-001 未配置、站点不匹配、请求方式或路径不支持时不调用上游',async()=>{
    const count=upstream.length;
    const proxy=base+'/_AMapService';
    for(const [path,method,status] of [['/v3/log/init?key=other-site','GET',400],['/v3/log/init','POST',405],['/unknown','GET',404]]){
      const result=await fetch(proxy+path,{method});
      assert.equal(result.status,status);
      assert.doesNotMatch(await result.text(),/fixture-private/);
    }
    try{
      delete process.env.AMAP_JS_SECURITY_CODE;
      assert.equal((await fetch(proxy+'/v3/log/init')).status,503);
    }finally{process.env.AMAP_JS_SECURITY_CODE='fixture-private';}
    assert.equal(upstream.length,count);
  });
  await t.test('TEST-MAP-002 上游失败隐藏原文，空响应结束请求且不缓存',async()=>{
    const url=base+'/_AMapService/v4/map/styles/theme';
    for(const fail of [()=>{throw Error('fixture-private');},()=>new Response('fixture-private',{status:500})]){
      respond=fail;
      const result=await fetch(url);
      assert.equal(result.status,502);
      assert.doesNotMatch(await result.text(),/fixture-private/);
    }
    respond=()=>new Response(null);
    const empty=await fetch(url);
    assert.equal(empty.status,200);
    assert.equal(empty.headers.get('cache-control'),'no-store');
    assert.equal(await empty.text(),'');
    assert.equal(upstream.at(-1).hostname,'webapi.amap.com');
  });
});

const executable=process.env.ROUTECARE_BROWSER || ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/chromium','/usr/bin/google-chrome',chromium.executablePath()].find(existsSync);

// Optional integration check against a running local app. Never request the host's actual location.
if(process.env.ROUTECARE_LIVE_URL)test('真实高德 JS SDK 转换模拟 GPS，重开页面后可回退到该次定位',async t=>{
  const url=new URL(process.env.ROUTECARE_LIVE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  const browser=await chromium.launch({executablePath:executable,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:946,height:836},permissions:['geolocation'],
    geolocation:{latitude:39.90,longitude:116.40,accuracy:25}});
  await page.goto(url.href,{waitUntil:'domcontentloaded'});
  await page.locator('.rc-map[data-provider=sdk] .rc-pin.position:not(.cached)').waitFor({timeout:22000});
  const fix=await page.evaluate(()=>JSON.parse(localStorage.getItem('rc.map.position')));
  assert.notEqual(fix.location,'116.400000,39.900000');
  const [lng,lat]=fix.location.split(',').map(Number);
  assert.ok(Math.abs(lng-116.40)<.015 && Math.abs(lat-39.90)<.015);
  await page.context().setGeolocation(null);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.gps:not([aria-busy])').waitFor();
  await page.locator('.rc-pin.position.cached').waitFor();
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('rc.map.position'))),fix);
});

if(process.env.ROUTECARE_LIVE_URL)test('真实高德分类图标、地图名称和地点详情联动',async t=>{
  const url=new URL(process.env.ROUTECARE_LIVE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  const browser=await chromium.launch({executablePath:executable,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:946,height:836},permissions:['geolocation'],
    geolocation:{latitude:39.9,longitude:116.4,accuracy:25}});
  await page.goto(url.href,{waitUntil:'domcontentloaded'});
  await page.locator('.rc-map[data-provider=sdk] .rc-pin.position').waitFor();
  await page.locator('[data-shortcut=nearby]').click();
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/around');
  await page.getByRole('button',{name:'咖啡',exact:true}).click();
  const {pois}=await (await response).json();
  const coffee=pois.findIndex(p=>p.typecode.startsWith('0505'));
  assert.ok(coffee>=0);
  const row=page.locator('.place-row').nth(coffee);
  await row.locator('.poi-symbol[data-cell="36"] canvas').waitFor();
  await page.locator('.facility .poi-label:visible').first().waitFor();
  const detail=await page.request.get(new URL('/api/place?id='+encodeURIComponent(pois[coffee].id),url).href);
  assert.equal((await detail.json()).id,pois[coffee].id);
  await row.click();
  const pin=page.locator('.rc-picked');
  await pin.locator('.poi-symbol[data-cell="36"] canvas').waitFor();
  assert.equal(await pin.locator('.poi-name').textContent(),pois[coffee].name);
  assert.match(await pin.locator('small').textContent(),/咖啡厅/);
  assert.equal(await page.locator('.place-title h2').textContent(),pois[coffee].name);
});
async function mapPage(t){
  const server=http.createServer(async(req,res)=>{
    const u=new URL(req.url,'http://fixture');
    if(u.pathname==='/api/map-config') return res.end(JSON.stringify({jsKey:'fixture-browser',servicePath:'/_AMapService'}));
    if(u.pathname==='/api/tasks')return res.end(JSON.stringify({configured:true,model:true,jobs:[]}));
    if(u.pathname==='/api/reverse')return res.end(JSON.stringify({address:'测试位置',adcode:'110101'}));
    if(/^\/[a-z-]+\.(js|css|html)$/.test(u.pathname)) {
      const mime={js:'text/javascript',css:'text/css',html:'text/html; charset=utf-8'};
      res.setHeader('Content-Type',mime[u.pathname.split('.').at(-1)]);
      return res.end(await readFile(new URL('../web'+u.pathname,import.meta.url)));
    }
    if(u.pathname==='/') {res.setHeader('Content-Type','text/html');return res.end('<html><body><div id="map" style="position:relative;width:360px;height:340px"></div></body></html>');}
    res.writeHead(404);res.end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({executablePath:executable,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let loads=0;
  await page.route('https://webapi.amap.com/maps?**',route=>{
    const u=new URL(route.request().url());
    assert.equal(u.searchParams.get('v'),'2.0');assert.equal(u.searchParams.get('key'),'fixture-browser');
    assert.equal(u.searchParams.has('jscode'),false);loads++;
    return route.fulfill({contentType:'text/javascript',body:'('+fixtureSdk.toString()+')();window['+JSON.stringify(u.searchParams.get('callback'))+']()'});
  });
  const base='http://127.0.0.1:'+server.address().port;
  return {base,page,errors,loads:()=>loads};
}

test('启动先定位，失败只使用设备缓存，迟到结果保留手动操作',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  await page.addInitScript(()=>{
    window.locationMode=sessionStorage.getItem('mode') || 'ok';
    window.requests=0;
    navigator.geolocation.getCurrentPosition=(ok,fail)=>{
      window.requests++;
      if(window.locationMode==='denied')return fail({code:1});
      if(window.locationMode==='timeout')return fail({code:3});
      const success=()=>ok({coords:{longitude:116.4,latitude:39.9}});
      if(window.locationMode==='delayed')window.finishPosition=success;
      else success();
    };
  });
  const start=async mode=>{
    await page.evaluate(value=>sessionStorage.setItem('mode',value),mode);
    await page.reload();
    await page.locator('.gps:not([aria-busy])').waitFor();
  };
  const origin=page.getByLabel('出发地',{exact:true});
  const routes=page.getByRole('button',{name:'路线',exact:true});
  await page.goto(base+'/index.html');
  await page.getByRole('button',{name:'我的位置',exact:true}).waitFor();
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('rc.map.position')));
  assert.equal(saved.location,'116.405000,39.903000');
  assert.ok(await page.evaluate(()=>maps[0].cameras.some(([x,y])=>Math.abs(x-116.405)<.005 && Math.abs(y-39.903)<.005)));
  assert.equal(await page.locator('.place-title').count(),0);
  await routes.click();
  assert.equal(await origin.inputValue(),'我的位置');
  await page.evaluate(()=>localStorage.setItem('rc.map.center',JSON.stringify('110,23')));
  for(const mode of ['denied','timeout','conversionError']){
    await start(mode);
    await page.getByRole('button',{name:'上次定位',exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>maps[0].initial),[116.405,39.903]);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('rc.map.position'))),saved);
    assert.equal(await page.evaluate(()=>window.requests),1);
    await routes.click();
    assert.equal(await origin.inputValue(),'上次定位');
  }
  await page.route('**/api/map-config',route=>route.fulfill({json:{}}),{times:1});
  await start('ok');
  await page.locator('.rc-map[data-provider=static] .rc-pin.position.cached').waitFor();
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('rc.map.position'))),saved);
  await page.evaluate(()=>localStorage.setItem('rc.map.position',JSON.stringify({location:'299,99',at:Date.now()})));
  await start('denied');
  assert.equal(await page.locator('.rc-pin.position').count(),0);
  await page.evaluate(()=>localStorage.removeItem('rc.map.position'));
  await start('denied');
  assert.equal(await page.locator('.rc-pin.position').count(),0);
  await routes.click();
  assert.equal(await origin.inputValue(),'');
  await page.evaluate(()=>sessionStorage.setItem('mode','delayed'));
  await page.reload();
  await page.waitForFunction(()=>window.maps?.[0] && window.finishPosition);
  await page.locator('.rc-map').dispatchEvent('wheel');
  await routes.click();
  await origin.fill('手动起点');
  await page.evaluate(()=>window.finishPosition());
  await page.locator('.gps:not([aria-busy])').waitFor();
  assert.equal(await origin.inputValue(),'手动起点');
  assert.deepEqual(await page.evaluate(()=>maps[0].cameras),[]);
  assert.deepEqual(errors,[]);
});

test('历史路线不抢启动视野，仍能从最近对话主动打开',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  const job={id:'previous',status:'ready',rev:1,text:'上次规划',message:'路线已生成',intent:{people:[],interests:[]}};
  let opened=0;
  await page.route('**/api/tasks?brief=1',route=>route.fulfill({json:{configured:true,model:true,jobs:[job]}}));
  await page.route('**/api/tasks/previous',route=>{opened++;return route.fulfill({json:job});});
  await page.addInitScript(()=>{
    localStorage.setItem('rc.plan.selected',JSON.stringify('previous'));
    navigator.geolocation.getCurrentPosition=(ok,fail)=>{
      if(localStorage.getItem('rc.map.position'))return fail({code:1});
      window.finishPosition=()=>ok({coords:{longitude:116.4,latitude:39.9}});
    };
  });
  await page.goto(base+'/index.html');
  await page.waitForFunction(()=>window.finishPosition && document.querySelector('.plan-sync').textContent.includes('高德地图'));
  await page.evaluate(()=>window.finishPosition());
  await page.getByRole('button',{name:'我的位置',exact:true}).waitFor();
  await page.reload();
  await page.getByRole('button',{name:'上次定位',exact:true}).waitFor();
  await page.getByRole('button',{name:'最近对话',exact:true}).click();
  const entry=page.locator('.conversation').filter({hasText:job.text});
  await entry.waitFor();
  assert.equal(opened,0);
  await entry.click();
  await page.locator('.rc-status').getByText(job.message).waitFor();
  assert.equal(opened,1);
  assert.deepEqual(errors,[]);
});

test('搜索与静态地图共用分类标记，同址可选店，选中后显示完整信息',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  const pois=[
    {name:'咖啡街一店',typecode:'050100',type:'餐饮服务;中餐厅;中餐厅',location:'116.401,39.901'},
    {name:'同址二店(东区)',typecode:'050500',type:'餐饮服务;咖啡厅;咖啡厅',distance:'1250',location:'116.401,39.901'},
    {name:'停车区',typecode:'150900',location:'116.411,39.892'},
    {name:'补能点',typecode:'011103',location:'116.39,39.91'},
    {name:'未知点位',location:'116.395,39.899'}
  ];
  await page.route('**/api/search?**',r=>r.fulfill({json:{pois}}));
  for(const provider of ['sdk','static']){
    if(provider==='static')await page.route('**/api/map-config',r=>r.fulfill({json:{}}));
    await page.goto(base+'/index.html');
    await page.locator('.rc-map[data-provider='+provider+']').waitFor();
    await page.getByLabel('搜索地点',{exact:true}).fill('测试');
    await page.locator('.place-row').first().waitFor();
    assert.deepEqual(await page.locator('.place-row .poi-symbol').evaluateAll(rows=>rows.map(r=>r.dataset.cell)),['35','36','84','98','107']);
    const group=page.locator('.facility:has(.poi-count)').first();
    assert.equal(await group.locator('.poi-name').textContent(),pois[0].name);
    assert.equal(await group.locator('.poi-count').textContent(),'2');
    await page.locator('.place-row').nth(1).hover();
    assert.equal(await group.evaluate(el=>el.classList.contains('highlight')),true);
    await group.press('Enter');
    await page.locator('.cluster-back').waitFor();
    assert.equal(await page.locator('.place-row').count(),2);
    await page.locator('.place-row').nth(1).click();
    const selected=page.locator('.facility.rc-picked');
    assert.equal(await selected.locator('.poi-symbol').getAttribute('data-cell'),'36');
    assert.equal(await selected.locator('.poi-name').textContent(),pois[1].name);
    assert.equal(await page.locator('.place-meta').textContent(),'咖啡厅 · 1.3 公里');
    await page.getByRole('button',{name:'去这里',exact:true}).click();
    assert.equal(await page.getByLabel('目的地',{exact:true}).inputValue(),pois[1].name);
  }
  assert.deepEqual(errors,[]);
});

test('从首页切入多程时 SDK 和静态底图保持编号、箭头及分程选择',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  await page.goto(base);
  await page.evaluate(async()=>{
    const {routeMap}=await import('/route-map.js');
    const places=['甲','乙','丙','丁'].map((name,n)=>({name,location:(120.65+n*.001)+',31.32'}));
    const stops=['origin','via0','via1','destination'].map((key,n)=>({key,place:places[n]}));
    const legs=places.slice(1).map((to,n)=>({from:places[n],to,order:n+1,mode:'ride',traffic:[],paths:[[places[n].location,to.location]]}));
    window.next={ordered:true,stops,place:places.at(-1),reports:[{person:{place:places[0]},legs}]};
    window.renderer=routeMap(document.querySelector('#map'),{place:places[0],reports:[]},{browse:true},d=>window.pick=d);
  });
  await page.locator('#map[data-provider=sdk]').waitFor();
  await page.evaluate(()=>renderer.scene(next,{browse:false}));
  const badges=()=>page.locator('.route-anchor').evaluateAll(pins=>pins.map(p=>p.firstChild.nodeValue));
  assert.deepEqual(await badges(),['起','1','2','终']);
  await page.getByRole('button',{name:'丙'}).press('Enter');
  assert.equal(await page.evaluate(()=>pick.leg.order),2);
  assert.deepEqual(await page.evaluate(()=>{
    renderer.update({selectedLeg:2});
    return [...maps[0].overlays].filter(o=>o.showDir).map(o=>o.strokeOpacity).sort();
  }),[.22,.22,1]);
  await page.evaluate(()=>maps[0].emit('error'));
  await page.locator('.rc-lines').waitFor();
  assert.deepEqual(await badges(),['起','1','2','终']);
  await page.getByRole('button',{name:'乙'}).press('Enter');
  assert.equal(await page.evaluate(()=>pick.leg.order),1);
  await page.evaluate(()=>renderer.scene({place:next.place,reports:[]},{browse:true}));
  assert.deepEqual(await badges(),[]);
  assert.deepEqual(errors,[]);
});

test('会合标出地铁换乘，地图降级保留车站，同方式备选中只突出选中的一条',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  await page.goto(base);
  await page.evaluate(async()=>{
    const {routeMap}=await import('/route-map.js');
    const {renderMission}=await import('/mission.js');
    const [start,a,b,c,end]=['起点','甲站','乙站','丙站','餐厅'].map((name,n)=>({name,location:(120.6+n*.01)+',31.32'}));
    const person={name:'我',origin:start.name,place:start,mode:'bus'};
    const at=Date.now();
    const leg={from:start,to:end,at,departure:at,mode:'bus',meters:6600,minutes:30,walkingMeters:650,fare:4,traffic:[],
      segments:[{kind:'metro',name:'地铁1号线',from:a,to:b,pathIndex:0,color:'#007733'},
        {kind:'metro',name:'地铁2号线',from:b,to:c,pathIndex:1,color:'#AB4411'}],
      paths:[[a.location,b.location],[b.location,c.location]],transferCount:1};
    const compared=['公交','地铁'].map((transitLabel,n)=>({id:'bus-'+n,transitLabel,mode:'bus',minutes:28+n*2,meters:6600,
      departure:'2026-12-10T17:00',congestion:[],fare:4,walkingMeters:650}));
    const report={person,legs:[leg],automatic:true,choiceId:'bus-1',basis:'balance',compared,minutes:30,meters:6600,arrival:at+1800000};
    const other={person:{...person,name:'同伴',mode:'walk'},legs:[{...leg,mode:'walk',segments:[],paths:[]}],minutes:32,meters:2600,arrival:at+1920000};
    const option={place:end,reports:[report,other],longest:32,spread:2,total:62,wait:2,latest:other.arrival};
    const job={text:'会合',status:'ready',intent:{meeting:true,people:[person,other.person],interests:[]},
      draft:{options:[option],recommendation:0,basis:'spread',verified:true,expires:at+600000,compare:[],alerts:[],errors:[],facilities:[]}};
    const root=document.createElement('section');document.body.append(root);
    renderMission(root,job,()=>{},{reveal(){},present:(o,s,pick)=>routeMap(document.querySelector('#map'),o,s,pick)});
  });
  await page.locator('#map[data-provider=sdk]').waitFor();
  const member=page.locator('.rc-member').first();
  assert.match(await member.innerText(),/地铁/);
  assert.match(await page.locator('.meeting-reason').innerText(),/耗时差.*2/);
  await member.click();
  assert.equal(await page.locator('.mode-comparison .chosen').count(),1);
  assert.match(await page.locator('.mode-comparison .chosen').innerText(),/地铁/);
  assert.match(await page.locator('.rc-detail').innerText(),/650 米/);
  assert.equal(await page.locator('.station').count(),3);
  assert.equal(await page.evaluate(()=>[...maps[0].overlays].some(o=>o.strokeColor==='#AB4411')),true);
  await page.getByRole('button',{name:/换乘 · 乙站/}).press('Enter');
  assert.match(await page.locator('.rc-detail').innerText(),/地铁1号线 → 地铁2号线/);
  await page.evaluate(()=>maps[0].emit('error'));
  await page.locator('.rc-lines').waitFor();
  await page.getByRole('button',{name:/上车 · 甲站/}).press('Enter');
  assert.match(await page.locator('.rc-detail').innerText(),/上车 · 甲站/);
  assert.deepEqual(errors,[]);
});

test('会合换店联动地图，调整目标时只提交变更的偏好，保留原有成员约束',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  await page.goto(base);
  await page.setViewportSize({width:320,height:740});
  await page.evaluate(async()=>{
    const {renderMission}=await import('/mission.js');
    const at=Date.now();
    const people=['甲','乙'].map(name=>({name,origin:name+'站',mode:'walk',limit:40}));
    const options=['甲店','乙店'].map((name,n)=>{
      const place={name,address:'沿街',location:'121,31'};
      const reports=people.map((person,k)=>{
        const minutes=n===k?20:30;
        const leg={from:person,to:place,mode:'walk',minutes,meters:1600,departure:at,at,traffic:[]};
        return {person,legs:[leg],minutes,meters:1600,arrival:at+minutes*60000};
      });
      return {place,reports,longest:30,wait:10,spread:10,total:50,latest:at+1800000,
        compareWith:1-n,fairness:{maxExtra:10,extra:reports.map(r=>r.minutes-20)}};
    });
    const job={text:'找个地方见面',status:'ready',intent:{meeting:true,people,interests:[]},
      draft:{options,recommendation:0,basis:'fairness',evaluation:{comparable:true},verified:true,
        expires:at+600000,compare:[],alerts:[],errors:[],facilities:[]}};
    const root=document.createElement('section');document.body.replaceChildren(root);
    root.className='task-output';
    window.edits=[];
    renderMission(root,job,change=>window.edits.push(change),{
      reveal:()=>{window.revealed=true;},
      present:o=>{window.shown=o.place.name;return {destroy(){}};}
    });
  });
  assert.match(await page.locator('.meeting-trade').innerText(),/甲多花 10 分钟/);
  await page.locator('.meeting-trade button').click();
  assert.equal(await page.locator('.rc-summary h2').innerText(),'乙店');
  assert.deepEqual(await page.evaluate(()=>[window.shown,window.revealed]),['乙店',true]);
  await page.locator('.meeting-reason > summary').click();
  assert.equal(await page.locator('.meeting-reason').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await page.locator('[data-route="goal-wait"]').click();
  await page.locator('[data-route="stagger"]').click();
  assert.deepEqual(await page.evaluate(()=>window.edits),[{fields:{meetingGoal:'wait'}},{fields:{departurePolicy:'flexible'}}]);
  assert.deepEqual(errors,[]);
});

test('多程对比可切换地图、采用备选、聚焦步行设施，调整偏好不覆盖硬条件',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  await page.goto(base);
  await page.setViewportSize({width:320,height:740});
  await page.evaluate(async()=>{
    const {renderMission}=await import('/mission.js');
    const root=document.createElement('section');document.body.replaceChildren(root);root.className='task-output';
    const at=Date.now(),from={name:'起点',location:'116.3,39.9'},to={name:'终点',location:'116.4,39.9'};
    const options=[26,39].map((minutes,n)=>{
      const leg={from,to,mode:'bus',minutes,departure:at,at,meters:3000,traffic:[],paths:[],transferCount:1};
      const report={person:{name:'我',origin:'起点',place:from,mode:'bus'},legs:[leg],minutes,arrival:at+minutes*60000,meters:3000};
      return {place:to,reports:[report],total:minutes,longest:minutes,latest:at+minutes*60000,
        journey:{walkingMeters:n?362:1134,maxWalkSeconds:n?340:800,walkTimeKnown:true,walkDistanceKnown:true,
          notices:[],maxWalkLeg:1,walkSeconds:n?340:1067,features:[{leg:1,type:4,location:'116.34,39.9'}]}};
    });
    const job={id:'ride',status:'ready',intent:{workflow:'route',mode:'bus',interests:[],journey:{maxWalkMinutes:15,goal:'shortWalks'}},
      draft:{options,recommendation:1,verified:true,expires:at+600000,compare:[],alerts:[],errors:[],facilities:[]}};
    window.edits=[];
    renderMission(root,job,(data,a)=>window.edits.push([data,a]),{reveal(){},present(o){
      window.current=o.total;return {update(){},destroy(){},locate(points){window.focused=points;}};
    }});
  });
  assert.match(await page.locator('.journey-stats').innerText(),/5 分 40 秒/);
  assert.match(await page.locator('.journey-trade').innerText(),/少走 772 米，多用 13 分钟/);
  await page.locator('.journey-trade button').click();
  assert.equal(await page.evaluate(()=>window.current),26);
  await page.locator('[data-route="adopt"]').click();
  await page.locator('.journey-info summary').click();
  await page.locator('[data-route="facility-0"]').click();
  assert.deepEqual(await page.evaluate(()=>window.focused),['116.34,39.9']);
  assert.match(await page.locator('.rc-detail').innerText(),/过街天桥/);
  await page.locator('[data-route="journey-fastest"]').click();
  assert.deepEqual(await page.evaluate(()=>window.edits),[[{index:0},'adopt'],[{fields:{journey:{goal:'fastest'}}},undefined]]);
  assert.deepEqual(errors,[]);
});

test('定位拒绝且没有缓存时，未操作过的默认地图中心不能作为对话位置发送',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base}=await mapPage(t);
  await page.addInitScript(()=>{navigator.geolocation.getCurrentPosition=(_ok,fail)=>fail({code:1});});
  await page.route('**/api/tasks',r=>r.fulfill({json:{}}));
  await page.goto(base+'/index.html');
  const send=async()=>{
    const request=page.waitForRequest(r=>r.url().endsWith('/api/tasks') && r.method()==='POST');
    await page.getByLabel('出行需求').fill('想找附近的停车场');
    await page.getByLabel('出行需求').press('Enter');
    return (await request).postDataJSON().mapContext;
  };
  const initial=await send();
  assert.ok(!initial.device && !initial.map);
  // The first response clears the submitted text. Wait for that acknowledgement
  // before entering the identical request again with a different map context.
  await page.waitForFunction(()=>document.querySelector('#plan-start textarea').value==='');
  await page.locator('.rc-map').dispatchEvent('wheel',{deltaY:50});
  const moved=await send();
  assert.ok(!moved.device && moved.map?.location);
});

test('首问等待正在进行的定位，选中地点与设备定位分开传递，保留用户指定的起点',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  await page.addInitScript(()=>{
    navigator.geolocation.getCurrentPosition=ok=>{window.finishPosition=()=>ok({coords:{longitude:116.4,latitude:39.9}});};
  });
  const poi={name:'小剧场',location:'116.414,39.93'};
  await page.route('**/api/search?**',r=>r.fulfill({json:{pois:[poi]}}));
  await page.route('**/api/tasks',route=>route.fulfill({json:{}}));
  await page.goto(base+'/index.html');
  await page.getByLabel('搜索地点',{exact:true}).fill('剧场');
  await page.locator('.place-row').click();
  await page.getByRole('button',{name:'问路克'}).click();
  const input=page.getByLabel('出行需求');
  await input.fill('从东门步行到这里');
  const sent=page.waitForRequest(r=>r.url().endsWith('/api/tasks') && r.method()==='POST');
  await input.press('Enter');
  await page.evaluate(()=>window.finishPosition());
  const data=(await sent).postDataJSON();
  assert.equal(data.mapContext.device.location,'116.405000,39.903000');
  assert.equal(data.mapContext.selected.location,poi.location);
  assert.equal(data.fields?.origin,undefined);
  assert.deepEqual(errors,[]);
});

test('按需求决定同步到智能选项，地图途经点、停留和分程方式随站序提交',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  const posted=[];
  const poi={name:'美术馆',location:'116.4201,39.929',typecode:'140000'};
  await page.route('**/api/search?**',r=>r.fulfill({json:{pois:[poi]}}));
  await page.route('**/api/tasks',route=>{
    posted.push(route.request().postDataJSON());
    return route.fulfill({json:{}});
  });
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(base+'/index.html');
  await page.locator('[data-shortcut=route]').click();
  const f=page.locator('.route-edit');
  const field=label=>f.getByLabel(label,{exact:true});
  await page.locator('.composer .mode').click();
  await page.getByRole('button',{name:'按需求决定',exact:true}).click();
  assert.equal(await f.locator('[name=mode]:checked').inputValue(),'auto');
  assert.equal(await page.locator('.composer .mode span').innerText(),'按需求决定');
  await field('出发地').fill('始发站');await field('目的地').fill('终到站');
  await f.locator('.add-stop').click();
  await field('地图选择途经点 1').click();
  await page.getByLabel('搜索地点',{exact:true}).fill('美术');
  await page.locator('.place-row').first().click();
  assert.equal(await field('途经点 1').inputValue(),poi.name);
  await field('途经点 1 停留分钟').fill('17');
  await f.locator('.multi-toggle').click();
  await field('第 1 程交通方式').selectOption('ride');
  await f.locator('.add-stop').click();
  await field('途经点 2').fill('公园');
  await field('上移途经点 2').click();
  assert.equal(await field('途经点 2').inputValue(),poi.name);
  await field('第 3 程交通方式').selectOption('bus');
  await f.locator('.add-stop').click();
  await field('删除途经点 3').click();
  for(const [width,height] of [[320,568],[946,836],[390,844]]){
    await page.setViewportSize({width,height});
    assert.equal(await f.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  }
  const sent=page.waitForResponse(r=>r.url().endsWith('/api/tasks') && r.request().method()==='POST');
  await f.locator('.primary').click();await sent;
  assert.equal(posted[0].direct,true);
  const {fields}=posted[0];
  assert.deepEqual(fields.waypoints,[{name:'公园',stay:0},{name:poi.name,stay:17}]);
  assert.deepEqual(fields.legModes,['auto','ride','bus']);
  assert.equal(fields.points.find(p=>p.key==='via1').location,poi.location);
  assert.ok(!fields.points.some(p=>p.key==='via0'));
  assert.deepEqual(errors,[]);
});

test('多人会合只需昵称、出发地，允许加减成员和对话补充，不发送默认方式',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors}=await mapPage(t);
  const posted=[];
  await page.route('**/api/tasks',route=>{
    posted.push(route.request().postDataJSON());
    return route.fulfill({json:{}});
  });
  await page.goto(base+'/index.html');
  await page.locator('[data-shortcut=meeting]').click();
  const form=page.locator('.editor .meeting-form');
  assert.deepEqual(await form.locator('input,select').evaluateAll(els=>els.map(e=>e.name)),['name','start','name','start']);
  assert.equal(await page.locator('.composer .mode').isVisible(),false);
  await page.emulateMedia({reducedMotion:'reduce'});
  for(const [width,height] of [[946,836],[320,568],[390,844]]){
    await page.setViewportSize({width,height});
    await page.waitForFunction(w=>window.innerWidth===w,width);
    assert.ok(await form.evaluate(f=>{
      const r=f.querySelector('.primary').getBoundingClientRect();
      return r.bottom<=document.querySelector('.composer').getBoundingClientRect().top && f.scrollWidth<=f.clientWidth;
    }),'会合表单在 '+width+'px 宽度时完整可见');
  }
  await form.getByText('添加成员',{exact:false}).click();
  assert.equal(await form.locator('.rc-person').count(),3);
  await form.getByText('移除',{exact:true}).last().click();
  const starts=form.locator('[name=start]');
  await starts.first().fill('甲站');await starts.last().fill('乙站');
  await page.getByLabel('出行需求').fill('晚上七点出发');
  const sent=page.waitForResponse(r=>r.url().endsWith('/api/tasks') && r.request().method()==='POST');
  await page.getByRole('button',{name:'规划会合路线'}).click();
  await sent;
  assert.deepEqual(posted[0].fields.people,[{name:'我',origin:'甲站'},{name:'朋友',origin:'乙站'}]);
  assert.equal(posted[0].fields.meeting,true);
  assert.match(posted[0].text,/晚上七点出发/);
  assert.equal(posted[0].direct,false);
  assert.deepEqual(errors,[]);
});

test('手机 JS 地图的覆盖物、路况层、点选、拖动与失效回退',{skip:executable?false:'本机缺少浏览器'},async t=>{
  const {page,base,errors,loads}=await mapPage(t);
  await page.goto(base);
  await page.evaluate(async()=>{
    const {routeMap}=await import('/route-map.js');
    const from={name:'苏州站',location:'120.60,31.33'},to={name:'东入口',location:'120.67,31.31'};
    const path=[from.location,to.location];
    const part={path,status:'拥堵',road:'东向路段'};
    window.option={place:to,reports:[{person:{place:from},legs:[{from,to,mode:'car',paths:[path],traffic:[part]}]}]};
    window.picks=[];
    window.render=(flags={})=>routeMap(document.querySelector('#map'),window.option,flags,d=>window.picks.push(d));
    const obsolete=window.render();obsolete.destroy();
    window.renderer=window.render();
  });
  await page.getByRole('button',{name:'苏州站'}).waitFor();
  assert.equal(loads(),1);
  assert.equal(await page.evaluate(()=>window._AMapSecurityConfig.serviceHost),base+'/_AMapService');
  await page.getByRole('button',{name:'路网实时路况'}).click();
  assert.ok(await page.evaluate(()=>trafficMap===maps[0]));
  await page.getByRole('button',{name:'东入口'}).click();
  const picked=await page.evaluate(()=>{
    const overlays=[...maps[0].overlays];
    overlays.find(o=>o.showDir && o.strokeColor==='#D83A32').emit('click');
    overlays.find(o=>o.title==='苏州站' && o.draggable).emit('dragend');
    renderer.update({straight:true});
    return {events:picks.map(d=>d.type),moved:picks.at(-1).location,
      dashed:[...maps[0].overlays].some(o=>o.strokeStyle==='dashed'),maps:maps.length,fits:maps[0].fits};
  });
  assert.deepEqual(picked,{events:['end','road','move'],moved:'120.650000,31.320000',dashed:true,maps:1,fits:1});
  const bounds=await page.evaluate(()=>{
    renderer.update({straight:false,original:option});
    renderer.locate(['120.60,31.33','120.67,31.31']);
    return {bounds:maps[0].bounds,original:[...maps[0].overlays].some(o=>o.zIndex===5 && o.strokeColor==='#53637d')};
  });
  assert.deepEqual(bounds,{bounds:{low:[120.6,31.31],high:[120.67,31.33]},original:true});
  await page.evaluate(()=>{
    renderer.destroy();picks.length=0;
    window.renderer=render({shell:true,padding:()=>[20,20,140,20]});
  });
  const end=page.getByRole('button',{name:'东入口'});
  await end.click();
  assert.deepEqual(await page.evaluate(()=>picks.map(p=>p.type)),['end']);
  const box=await end.boundingBox();
  await page.mouse.move(box.x+8,box.y+8);
  await page.mouse.down();
  await page.mouse.move(box.x+38,box.y+18,{steps:4});
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>picks.map(p=>p.type)),['end','move']);
  assert.equal(await page.evaluate(()=>picks.at(-1).location),'120.673000,31.311000');
  await page.evaluate(()=>{
    renderer.destroy();const leg=option.reports[0].legs[0];leg.forecast=true;leg.traffic=[];window.renderer=render();
  });
  await page.getByRole('button',{name:'苏州站'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'路网实时路况'}).count(),0);
  assert.ok(await page.evaluate(()=>maps[0].destroyed && maps[1].destroyed && trafficMap===null && [...maps[2].overlays].some(o=>o.strokeStyle==='dashed' && o.strokeColor==='#718096')));
  await page.evaluate(()=>maps[2].emit('error'));
  await page.locator('.rc-lines').waitFor();
  await page.getByText(/底图加载失败 · 保留路线/).waitFor();
  assert.equal(await page.getByRole('button',{name:'东入口'}).count(),1);
  assert.deepEqual(errors,[]);
});
