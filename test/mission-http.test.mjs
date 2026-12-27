import {modelReply,testModel} from './fixtures.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {chinaDate} from '../intent.mjs';

const originPoi={id:'a',name:'苏州站',location:'120.606,31.329',cityname:'苏州',adcode:'320500'};
const endPoi={id:'b',name:'苏州中心商场',location:'120.676,31.319',cityname:'苏州',adcode:'320500',
  navi:{entr_location:'120.675,31.318'},address:'东入口'};
const groupOrigins=[originPoi,{...originPoi,id:'c',name:'东方之门',location:'120.670,31.320'},
  {...originPoi,id:'d',name:'拙政园',location:'120.620,31.325'}];
async function until(check,label) {
  for(let i=0;i<250;i++) {
    const result=await check();
    if(result) return result;
    await delay(60);
  }
  assert.fail('等待超时 '+label);
}

test('分时驾车从 SQLite 续跑，晚到的预测无法覆盖最新出发时刻', {timeout:120000},async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'routecare-driving-'));
  const date=chinaDate(Date.now()+86400000);
  const at=time=>Date.parse(date+'T'+time+':00+08:00');
  const counts=new Map(),held=[];
  const winterRequest='明天16:12从苏州站到苏州中心商场，只坐公共交通。怕冷，连续步行最多15分钟，尽量缩短，看看天气。';
  const winterStrategies=new Set();
  let hold='17:30',deny=false;
  const provider=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://fixture'),q=u.searchParams;
    if(u.pathname==='/model') return modelReply(req,res,params=>{
      if(params.text===winterRequest&&!params.options)return {action:'plan',workflow:'route',fields:{
        origin:originPoi.name,destination:endPoi.name,mode:'bus',date,time:'16:12',
        journey:{cold:true,weather:true,transit:'public',goal:'shortWalks',maxWalkMinutes:15}}};
      if(params.objective?.indices)return {action:'choose',index:params.objective.indices[0]};
      if(params.options) return {action:'choose',index:0};
      if(params.text==='看看附近的展馆')return {action:'plan',workflow:'nearby',fields:{origin:'@device',nearby:{keywords:['展馆'],radius:3200}}};
      if(params.text==='骑行去第二家')return {action:'plan',workflow:'route',fields:{mode:'ride',destination:'@result2'}};
      if(params.text==='改找充电站')return {action:'plan',workflow:'charge',fields:{origin:'@device',nearby:{keywords:['充电站'],radius:2500}}};
      if(params.manual?.meeting) return {action:'plan',fields:{}};
      const time=params.text.match(/^(\d\d:\d\d) 出发/);
      return {action:'plan',fields:time?{time:time[1]}:{origin:originPoi.name,destination:endPoi.name,mode:'car'}};
    });
    const tool=u.pathname.split('/').at(-1);
    function send(data){res.end(JSON.stringify(data));}
    if(tool==='staticmap') return send({status:'0',infocode:'10012'});
    if(tool==='around' && q.get('keywords')==='展馆'){
      assert.equal(q.get('location'),originPoi.location);
      return send({status:'1',pois:[groupOrigins[1],endPoi]});
    }
    const forecast=u.pathname==='/v4/etd/driving';
    const time=forecast?new Date(Number(q.get('firsttime'))*1000+8*3600000).toISOString().slice(11,16):'';
    const key=time || q.get('keywords') || tool;
    counts.set(key,(counts.get(key)||0)+1);
    if(tool==='text') return send({status:'1',pois:[...groupOrigins,endPoi].filter(p=>p.name===q.get('keywords'))});
    if(tool==='weatherInfo')return send({status:'1',forecasts:[{city:'苏州',adcode:originPoi.adcode,
      casts:[{date,dayweather:'晴',nightweather:'雪',daytemp:'4',nighttemp:'-5'}]}]});
    if(tool==='integrated'&&q.get('time')==='16-12'){
      const strategy=q.get('strategy');
      winterStrategies.add(strategy);
      const station={name:'换乘站',location:'120.610,31.327'};
      const route=(duration,meters,seconds)=>({duration,distance:8000,walking_distance:meters,segments:[
        {walking:{distance:meters,duration:seconds,steps:[{polyline:originPoi.location+';'+station.location}]}},
        {bus:{buslines:[{name:'轨道交通1号线',type:'地铁线路',duration:duration-seconds,distance:8000-meters,
          polyline:station.location+';'+endPoi.navi.entr_location,departure_stop:station,arrival_stop:endPoi}]}}
      ]});
      const transits=strategy==='3'?[route(39*60,362,340)]:[route(26*60,1134,800)];
      if(strategy==='8')transits.push(route(21*60,1260,901),route(18*60,900,0));
      return send({status:'1',route:{transits}});
    }
    if(tool==='integrated') return send({status:'1',route:{transits:[{duration:1800,distance:8000,segments:[]}]}});
    if(tool==='bicycling' || tool==='around') {
      const respond=()=>send(tool==='around'?{status:'1',pois:[]}:
        {status:'1',route:{paths:[{duration:2100,distance:7000,steps:[{polyline:[q.get('origin'),q.get('destination')].join(';')}]}]}});
      if(hold===key) held.push(respond);else respond();
      return;
    }
    const polyline=[originPoi.location,time==='17:30'?'120.641,31.320':'120.631,31.318',endPoi.navi.entr_location].join(';');
    if(forecast) {
      const respond=()=>send(deny?{errcode:'10012'}:{errcode:0,data:{paths:[{distance:'13000',steps:[{polyline,road:'东向高架'}]}],
        time_infos:[{starttime:at(time),elements:[{pathindex:0,duration:time==='17:00'?65:50,restriction:0,
          tmcs:time==='17:30'?[]:[{status:'拥堵',polyline}]}]}]}});
      if(hold===time) held.push(respond);
      else respond();
      return;
    }
    assert.equal(tool,'driving');
    if(q.get('strategy')==='32')return send({status:'1',route:{paths:[1260,1200].map((duration,n)=>({
      distance:6000+800*n,cost:{duration},steps:[{polyline,road_name:'东向高架',tmcs:[{tmc_status:'拥堵',tmc_polyline:polyline}]}]
    }))}});
    send({status:'1',route:{paths:[{distance:'15000',cost:{duration:'3900'},steps:[{polyline,road_name:'东向高架',
      tmcs:[{tmc_status:'拥堵',tmc_polyline:polyline}]}]}]}});
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  let child,url,cookie;
  async function boot() {
    child=spawn(process.execPath,['server.mjs'],{cwd:new URL('../',import.meta.url),windowsHide:true,
      env:{...process.env,HOST:'127.0.0.1',PORT:'0',NODE_ENV:'test',AMAP_WEB_KEY:'fixture',AMAP_JS_KEY:'',AMAP_JS_SECURITY_CODE:'',...testModel(provider),
        ROUTECARE_DB:path.join(dir,'tasks.sqlite'),AMAP_TEST_URL:'http://127.0.0.1:'+provider.address().port+'/v5/'}});
    let output='';
    child.stdout.on('data',chunk=>{output+=chunk;});
    const match=await until(()=>output.match(/listening on (\d+)/),'服务启动');
    url='http://127.0.0.1:'+match[1];
  }
  async function stop(){
    if(!child || child.exitCode!==null || child.signalCode) return;
    const done=once(child,'exit');child.kill('SIGKILL');await done;
  }
  t.after(async()=>{
    await stop();provider.closeAllConnections();provider.close();
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  async function api(suffix='',data) {
    const r=await fetch(url+'/api/tasks'+suffix,{method:data?'POST':'GET',headers:{cookie:cookie || '','Content-Type':'application/json'},
      body:data?JSON.stringify({requestId:randomUUID(),...data}):undefined});
    if(r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
    const result=await r.json();
    assert.equal(r.ok,true,JSON.stringify(result));return result;
  }
  await boot();await api();
  assert.deepEqual(await (await fetch(url+'/api/map-config')).json(),{jsKey:'',servicePath:null});
  const j=await api('',{text:'从苏州站开车去苏州中心商场',fields:{time:'17:00',date,deadline:'18:10',compare:true}});
  const id='/'+j.id;
  const ready=()=>until(async()=>{const j=await api(id);return j.status==='ready' && j;},'驾车方案');
  await until(()=>held.length,'预测请求');await stop();
  hold=null;held.splice(0).forEach(f=>f());await boot();
  const result=await ready();
  assert.deepEqual(Object.fromEntries(counts),{'苏州站':1,'苏州中心商场':1,'17:00':1,'17:30':2});
  assert.equal(result.draft.compare[0].option.slack,-10);

  hold='16:40';
  await api(id+'/revise',{rev:1,fields:{time:'16:40',compare:false}});
  await until(()=>held.length,'旧修订预测');
  await api(id+'/revise',{rev:2,fields:{time:'16:50'}});
  hold=null;held.splice(0).forEach(f=>f());
  const changed=await ready();
  assert.equal(changed.rev,3);assert.equal(changed.draft.options[0].reports[0].legs[0].forecastAt,at('16:50'));
  assert.equal(changed.draft.options[0].latest,at('17:40'));
  await api(id+'/revise',{rev:3,fields:{time:'17:00',compare:true}});
  await ready();

  const executable=process.env.ROUTECARE_BROWSER || [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome',chromium.executablePath()
  ].find(existsSync);
  await t.test('手机宽度比较、分段、底图失败、拖动与撤回、采纳和 H5 导航',
    {skip:executable?false:'本机缺少浏览器'},async()=>{
    const browser=await chromium.launch({executablePath:executable,headless:true});
    try {
      const ctx=await browser.newContext({viewport:{width:390,height:844}});
      await ctx.addCookies([{name:'rc_session',value:cookie.split('=')[1],url}]);
      const page=await ctx.newPage();
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.goto(url);
      const button=name=>page.getByRole('button',{name,exact:true});
      await page.getByText(/路上少花 15 分钟，到达晚 15 分钟，超时 10 分钟/).waitFor();
      await page.getByText('底图加载失败 · 保留路线').waitFor();
      await page.getByText('逐段路况与经过时段').click();
      await button('我 · 东向高架 · 拥堵').click();
      await page.locator('.rc-detail').getByText(/17:00 出发的预测为拥堵/).waitFor();
      await button('对比时刻 · 17:30').click();
      await page.locator('.rc-totals strong').getByText('18:20').waitFor();
      await button('叠加原路线').click();
      assert.equal(await button('叠加原路线').getAttribute('aria-pressed'),'true');
      await page.locator('.rc-sheet > summary').click();
      await page.getByLabel('可交互路线地图').waitFor();
      await page.locator('.rc-sheet > summary').click();
      assert.equal(await button('采用这份方案').count(),0);
      assert.equal(await page.getByRole('button',{name:'路网实时路况'}).count(),0);
      await button('原出发时刻').click();
      await page.getByRole('slider').evaluate(el=>{el.value='1000';el.dispatchEvent(new Event('change',{bubbles:true}));});
      await page.locator('.rc-slider output').getByText('16:40').waitFor();
      await button('恢复上一版').click();
      await page.getByText(/路上少花 15 分钟，到达晚 15 分钟/).waitFor();
      await button('采用这份方案').click();
      await page.locator('.hero h2').getByText('苏州站 → 苏州中心商场').waitFor();
      await page.locator('[data-act=node-1]').click();
      const href=new URL(await page.getByRole('link',{name:'高德网页版'}).getAttribute('href'));
      assert.equal(href.searchParams.get('callnative'),'0');assert.equal(href.searchParams.get('mode'),'car');
      assert.equal(href.searchParams.get('to'),endPoi.navi.entr_location+','+endPoi.name);
      assert.equal(href.searchParams.get('from'),originPoi.location+','+originPoi.name);
      await button('复制目的地').waitFor();
      await page.locator('#modal [data-act=close]').click();
      await page.locator('#trip-view [data-act=planner]').click();
      const original=await ready(),sent=[];
      let release;
      await page.route('**/api/tasks/*/revise',async route=>{
        sent.push(route.request().postDataJSON());
        if(sent.length===1) await new Promise(resolve=>{release=resolve;});
        await route.continue();
      });
      try {
        await page.locator('.plan-edit textarea').fill('16:20 出发');await button('提交调整').click();
        await until(()=>release,'第一次编辑等待响应');
        await page.locator('.plan-edit textarea').fill('16:25 出发');await button('提交调整').click();
      } finally {release?.();}
      await page.locator('.rc-slider output').getByText('16:25').waitFor();
      assert.deepEqual(sent.map(s=>s.rev),[original.rev,original.rev+1]);
      assert.equal((await ready()).rev,original.rev+2);
      assert.deepEqual(errors,[]);
      // Use a clean browser session to exercise the empty map and explicit route form.
      const fresh=await browser.newPage({viewport:{width:390,height:844}});
      fresh.on('pageerror',e=>errors.push(e.message));
      await fresh.goto(url);
      const tap=name=>fresh.getByRole('button',{name,exact:true}).click();
      const sheet=fresh.locator('.assistant');
      await sheet.waitFor();
      assert.equal(await sheet.getAttribute('data-level'),'compact');
      for(const [width,height] of [[320,568],[768,1024],[844,390],[1440,900],[390,844]]){
        await fresh.setViewportSize({width,height});
        await fresh.waitForFunction(()=>Math.abs(document.body.clientHeight-innerHeight)<=1);
        const layout=await fresh.evaluate(()=>{
          const visible=selector=>{
            const {left,right,top,bottom,height}=document.querySelector(selector).getBoundingClientRect();
            return left>=0 && right<=innerWidth+1 && top>=0 && bottom<=innerHeight+1 && height>0;
          };
          return ['.search-bar','.shortcuts','.assistant','.send'].filter(selector=>!visible(selector));
        });
        assert.deepEqual(layout,[],width+' × '+height+' 视口的首页控件需完整可见');
      }
      await tap('路线');
      for(const [width,height] of [[946,836],[390,844]]){
        await fresh.setViewportSize({width,height});
        await fresh.waitForFunction(()=>Math.abs(document.body.clientHeight-innerHeight)<=1);
        for(const label of ['出发地','目的地']){
          const input=fresh.getByLabel(label,{exact:true});
          await input.fill('很长的地点名称'.repeat(8));
          const contained=await input.evaluate(el=>{
            const field=el.closest('.address-field'),ring=getComputedStyle(field);
            const box=el.getBoundingClientRect();
            return getComputedStyle(el).outlineStyle==='none' && ring.outlineStyle==='solid' &&
              parseFloat(ring.outlineWidth)+parseFloat(ring.outlineOffset)<=0 &&
              box.left>=field.querySelector('span').getBoundingClientRect().right &&
              box.right<=field.querySelector('button').getBoundingClientRect().left;
          });
          assert.ok(contained,width+' × '+height+' '+label+'的焦点框应在地址栏内');
        }
      }
      await fresh.getByLabel('出发地',{exact:true}).fill(originPoi.name);
      await fresh.getByLabel('目的地',{exact:true}).fill(endPoi.name);
      assert.equal(await fresh.locator('.sheet-scroll').evaluate(el=>el.scrollTop),0);
      await tap('规划路线');
      await tap('方案 2 · 20 分');
      assert.match(await fresh.locator('.rc-totals').innerText(),/6\.8/);
      const grip=fresh.getByRole('button',{name:'调整面板高度'});
      await sheet.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
      const handle=await grip.boundingBox();
      await fresh.mouse.move(handle.x+handle.width/2,handle.y+10);
      await fresh.mouse.down();
      await fresh.mouse.move(handle.x+handle.width/2,handle.y-256,{steps:8});
      await fresh.mouse.up();
      assert.equal(await sheet.getAttribute('data-level'),'full');
      await fresh.evaluate(async()=>{
        for(let n=0;n<10;n++){
          document.querySelectorAll('.rc-tabs button')[n%2].click();
          await new Promise(requestAnimationFrame);
        }
      });
      assert.equal(await fresh.locator('.rc-map').count(),1);
      assert.match(await fresh.locator('.rc-totals').innerText(),/6\.8/);
      const timings=await sheet.evaluate(async el=>{
        await Promise.all(el.getAnimations().map(a=>a.finished));
        const stamps=[];
        const measure=()=>new Promise(resolve=>requestAnimationFrame(time=>{stamps.push(time);resolve();}));
        await measure();
        for(let n=0;n<21;n++){
          el.querySelector('.minimize').click();
          const start=stamps.at(-1);
          do {await measure();}while(stamps.at(-1)-start<260);
        }
        return stamps.slice(1).map((time,n)=>time-stamps[n]);
      });
      const median=timings.sort((a,b)=>a-b)[Math.floor(timings.length/2)];
      const p95=timings[Math.ceil(timings.length*.95)-1];
      t.diagnostic('390 × 844 面板往返采样 '+timings.length+' 帧，帧间隔中位 '+median.toFixed(1)+' ms，P95 '+p95.toFixed(1)+' ms，最长 '+timings.at(-1).toFixed(1)+' ms');
      assert.equal(await sheet.getAttribute('data-level'),'compact');
      assert.match(await fresh.locator('.trip-glance').innerText(),/20 分钟.*拥堵/);
      await tap('展开面板');
      await tap('采用这份方案');
      await fresh.locator('#trip-view .hero h2').waitFor();
      assert.equal(await fresh.evaluate(()=>document.documentElement.scrollWidth),390);
      assert.deepEqual(errors,[]);
      await fresh.close();
    } finally {await browser.close();}
  });
  await t.test('输入框直接调用附近、接续路线和充电检索，地图与四入口同步',
    {skip:executable?false:'本机缺少浏览器'},async()=>{
    const browser=await chromium.launch({executablePath:executable,headless:true});
    try{
      const page=await browser.newPage({viewport:{width:390,height:844}});
      page.setDefaultTimeout(14000);
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(location=>localStorage.setItem('rc.map.position',JSON.stringify({location,at:Date.now()-5000})),originPoi.location);
      await page.goto(url);
      const send=async text=>{
        const input=page.getByLabel('出行需求');
        await input.fill(text);await input.press('Enter');
      };
      const current=()=>page.locator('.shortcuts [aria-pressed=true]').innerText();
      assert.deepEqual(await page.locator('.shortcuts button').allInnerTexts(),['路线','附近','会合','充电']);
      await send('看看附近的展馆');
      await page.locator('.assistant-places .place-row').nth(1).waitFor();
      assert.equal(await current(),'附近');
      assert.match(await page.locator('.assistant-places').innerText(),/上次定位/);
      await page.locator('.assistant-places .place-row').nth(1).click();
      await page.locator('.rc-pin.rc-picked').waitFor();
      assert.equal(await page.locator('.rc-pin.rc-picked').getAttribute('aria-label'),endPoi.name);
      await send('骑行去第二家');
      await page.locator('.rc-totals').waitFor();
      assert.equal(await current(),'路线');
      assert.match(await page.locator('.rc-summary').innerText(),/苏州中心商场/);
      await send('改找充电站');
      await page.locator('.assistant-places .empty').waitFor();
      assert.equal(await current(),'充电');
      assert.equal(await page.locator('.rc-pin.destination').count(),0);
      await page.locator('[data-route=undo]').click();
      await page.locator('.rc-totals').waitFor();
      assert.equal(await current(),'路线');
      assert.deepEqual(errors,[]);
    }finally{await browser.close();}
  });
  await t.test('TEST-E2E-001 从对话规划冬季路线，改为最快仍排除超限一秒的方案',
    {skip:executable?false:'本机缺少浏览器'},async()=>{
    const browser=await chromium.launch({executablePath:executable,headless:true});
    try{
      const page=await browser.newPage({viewport:{width:390,height:844}});
      page.setDefaultTimeout(14000);
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
      await page.goto(url);
      const input=page.getByLabel('出行需求');
      await input.fill(winterRequest);
      await input.press('Enter');
      const stats=page.locator('.journey-stats');
      await stats.waitFor();
      assert.match(await stats.innerText(),/步行 362 米.*5 分 40 秒/);
      assert.match(await stats.innerText(),/少走 772 米，多用 13 分钟/);
      assert.ok(winterStrategies.has('3'));
      await stats.locator('summary').click();
      assert.match(await stats.innerText(),/夜间 雪 -5℃/);
      for(const width of [320,946,390]){
        await page.setViewportSize({width,height:844});
        await page.waitForFunction(w=>document.documentElement.clientWidth===w,width);
        assert.ok(await stats.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth),'路线摘要溢出 '+width);
      }
      await stats.getByRole('button',{name:'更快到达',exact:true}).click();
      await page.locator('.rc-tabs .selected').filter({hasText:'26 分'}).waitFor();
      assert.ok(winterStrategies.has('8'));
      assert.match(await stats.innerText(),/步行 1134 米/);
      assert.equal(await page.locator('.rc-tabs button').count(),2);
      assert.doesNotMatch(await page.locator('.rc-tabs').innerText(),/(18|21) 分/);
      assert.deepEqual(errors,[]);
    }finally{await browser.close();}
  });
  deny=true;
  const before=await ready();
  const laterTime=new Date(before.draft.compare[0].at+8*3600000).toISOString().slice(11,16);
  const laterCalls=counts.get(laterTime);
  await api(id+'/refresh',{rev:before.rev});
  const fallback=await ready();
  assert.equal(fallback.draft.compare[0].travelDelta,0);
  assert.deepEqual(fallback.draft.options[0].reports[0].legs[0].traffic,[]);
  assert.match(fallback.draft.alerts.join(' '),/10012.*按当前耗时试排/);
  assert.equal(counts.get(laterTime),laterCalls,'本次修订已得到权益拒绝，第二个时刻无需重复探测');

  await t.test('会合成员算路和沿途设施查询分别中断，有效结果跨重启复用',async()=>{
    const before=new Map(counts);
    hold='bicycling';
    const group=await api('',{text:'三人会合',fields:{meeting:true,destination:endPoi.name,interests:['咖啡'],along:true,
      people:groupOrigins.map((p,n)=>({name:'成员'+n,origin:p.name,mode:['car','bus','ride'][n]}))}});
    await until(()=>held.length,'骑行成员正在算路');await stop();
    hold='咖啡';held.splice(0).forEach(f=>f());await boot();
    await until(()=>held.length,'沿途设施正在查询');await stop();
    hold=null;held.splice(0).forEach(f=>f());await boot();
    const done=await until(async()=>{const task=await api('/'+group.id);return task.status==='ready' && task;},'恢复会合路线');
    const delta=key=>counts.get(key)-(before.get(key) || 0);
    assert.deepEqual(['driving','integrated','bicycling'].map(delta),[1,1,2]);
    const facilities=done.trace.filter(s=>s.tool==='around');
    assert.equal(delta('咖啡'),facilities.length+1);
    assert.ok(facilities.length>0);
    assert.deepEqual(done.draft.options[0].reports.map(r=>r.minutes),[65,30,35]);
    assert.equal(done.rev,1);assert.equal(done.budget,64-done.completed-2);
  });
});
