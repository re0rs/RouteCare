import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {exampleResponse,modelReply,testModel} from './fixtures.js';
import {chromium} from 'playwright-core';

const project=fileURLToPath(new URL('../',import.meta.url));
const text='周六下午两点从苏州站出发，五点前回来，步行逛一条老街，你来选。';
const base={origin:'苏州站',mode:'walk',roundTrip:true,stay:60,time:'14:00',deadline:'17:00',
  discovery:{target:'via',keywords:['历史街区'],anchor:'origin',radius:4000}};
const clock=ms=>new Date(ms+8*3600000).toISOString().slice(11,16);
async function until(check, label) {
  const deadline=Date.now()+15000;
  do { const value=await check();if(value) return value;await delay(60); } while(Date.now()<deadline);
  assert.fail('超时：'+label);
}

test('HTTP + SQLite：进程硬中断、幂等提交、修订与恢复', {timeout:180000},async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'routecare-walk-'));
  const counts=new Map(), callbacks=[];
  let hold=true, rateLimit=0;
  const provider=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://fixture'), p=Object.fromEntries(url.searchParams);
    if(url.pathname==='/model') return modelReply(req,res,params=>{
      if(params.options) return {action:'choose',index:0};
      if(params.text==='步行去老街拍照') return {action:'ask',fields:{mode:'walk'},question:'需要从哪里出发？'};
      const changes={'多逛半小时':{stay:90},'少逛半小时':{stay:60},'16:00 前回站':{deadline:'16:00'}};
      return {action:'plan',fields:changes[params.text] || base};
    });
    assert.equal(p.key,'fixture-key');
    if(url.pathname==='/v3/staticmap')return res.end(JSON.stringify({status:'0',infocode:'10012'}));
    const tool={'/v5/place/text':'search','/v5/place/around':'around','/v5/direction/walking':'walk'}[url.pathname];
    assert.ok(tool,'未模拟的高德接口 '+url.pathname);
    const key=tool==='walk'?p.origin+'>'+p.destination:tool;
    counts.set(key,(counts.get(key)||0)+1);
    if(tool==='search'){assert.equal(p.region,undefined);assert.equal(p.keywords,'苏州站');}
    if(tool==='walk') {
      assert.equal(p.show_fields,'cost,polyline');
      assert.ok(p.origin_id && p.destination_id);
    }
    if(rateLimit){rateLimit--;res.end(JSON.stringify({status:'0',infocode:'10021'}));return;}
    const finish=()=>res.end(JSON.stringify(exampleResponse(tool,p)));
    if(hold && key==='120.594,31.318>120.606,31.329') callbacks.push(finish);
    else finish();
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  let child, origin, cookie='';
  async function start(){
    child=spawn(process.execPath,['server.mjs'],{cwd:project,windowsHide:true,
      env:{...process.env,PORT:'0',HOST:'127.0.0.1',NODE_ENV:'test',...testModel(provider),AMAP_JS_KEY:'',AMAP_JS_SECURITY_CODE:'',
        AMAP_WEB_KEY:'fixture-key',AMAP_TEST_URL:'http://127.0.0.1:'+provider.address().port+'/v5/',ROUTECARE_DB:path.join(folder,'tasks.sqlite')},
      stdio:['ignore','pipe','pipe']});
    let output='';
    child.stdout.on('data',d=>{output+=d;});
    await until(()=>/listening on (\d+)/.test(output),'服务启动');
    origin='http://127.0.0.1:'+output.match(/listening on (\d+)/)[1];
  }
  async function stop(){
    if(!child || child.exitCode!==null || child.signalCode) return;
    const exit=once(child,'exit');child.kill('SIGKILL');await exit;
  }
  t.after(async()=>{await stop();provider.closeAllConnections();provider.close();await rm(folder,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  async function api(suffix='',data){
    const r=await fetch(origin+'/api/tasks'+suffix,{method:data?'POST':'GET',headers:{cookie,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});
    if(r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
    const j=await r.json();assert.ok(r.ok,JSON.stringify(j));return j;
  }
  const waitStatus=(id,status)=>until(async()=>{const j=await api('/'+id);return j.status===status && j;},status);
  await start();await api();
  const submit={text,requestId:randomUUID()};
  const job=await api('',submit);
  assert.equal((await api('',submit)).id,job.id);
  await until(()=>callbacks.length,'第一次回程请求');
  assert.equal((await api('/'+job.id)).completed,4);
  await stop();
  hold=false;callbacks.splice(0).forEach(f=>f());
  await start();
  const ready=await waitStatus(job.id,'ready');
  const original=structuredClone(ready.draft);
  assert.deepEqual([...counts.values()],[1,1,1,2,1,1]);
  assert.equal(clock(ready.draft.options[0].latest),'16:15');assert.equal(ready.draft.options[0].slack,45);
  t.diagnostic('硬中断后累计调用 '+JSON.stringify(Object.fromEntries(counts))+'；原草案 16:15 返站');
  const before=[...counts];
  const change={text:'多逛半小时',rev:1,requestId:randomUUID()};
  await api('/'+job.id+'/revise',change);await api('/'+job.id+'/revise',change);
  const revised=await waitStatus(job.id,'ready');
  assert.equal(revised.rev,2);assert.equal(clock(revised.draft.options[0].latest),'16:45');assert.equal(revised.draft.options[0].slack,15);
  assert.deepEqual([...counts],before);
  const clean=await api('',{text,requestId:randomUUID()});
  const baseline=await waitStatus(clean.id,'ready');
  for(const k of ['latest','slack']) assert.equal(baseline.draft.options[0][k],original.options[0][k]);
  const isolated=await fetch(origin+'/api/tasks/'+job.id);assert.equal(isolated.status,404);
  const q=await api('',{text:'步行去老街拍照',requestId:randomUUID()});
  await waitStatus(q.id,'question');await stop();await start();
  assert.equal((await api('/'+q.id)).status,'question');
  await api('/'+q.id+'/revise',{text,rev:1,requestId:randomUUID()});await waitStatus(q.id,'ready');
  // Revise while an old return route is in flight.
  hold=true;
  const stale=await api('',{text,requestId:randomUUID()});await until(()=>callbacks.length,'待修订回程');
  await api('/'+stale.id+'/revise',{text:'16:00 前回站',rev:1,requestId:randomUUID()});
  hold=false;callbacks.splice(0).forEach(f=>f());
  const conflict=await waitStatus(stale.id,'conflict');assert.equal(conflict.intent.deadline,'16:00');
  assert.ok(conflict.message.includes('15 分钟'));
  rateLimit=1;
  const limited=await api('',{text,requestId:randomUUID()});
  await waitStatus(limited.id,'retrying');await waitStatus(limited.id,'ready');
  hold=true;
  const cancel=await api('',{text,requestId:randomUUID()});await until(()=>callbacks.length,'待取消回程');
  await api('/'+cancel.id+'/cancel',{rev:1,requestId:randomUUID()});
  callbacks.splice(0).forEach(f=>f());await stop();await start();
  assert.equal((await api('/'+cancel.id)).status,'cancelled');
  const executable=process.env.ROUTECARE_BROWSER || [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium','/usr/bin/google-chrome',chromium.executablePath()
  ].find(existsSync);
  await t.test('手机宽度浏览器：关页、补答、修订、双标签采纳、导航与旧行程迁移',
    {skip:executable?false:'设置 ROUTECARE_BROWSER 以执行浏览器验收'},async()=>{
    const browser=await chromium.launch({executablePath:executable,headless:true});
    try {
      const context=await browser.newContext({viewport:{width:390,height:844}});
      context.setDefaultTimeout(15000);
      let page=await context.newPage();
      const errors=[];context.on('weberror',e=>errors.push(e.error().message));
      await page.goto(origin+'/icons/flag.svg');
      await page.evaluate(()=>{
        localStorage.setItem('rc.trips',JSON.stringify([{id:'legacy',title:'迁移前行程',area:'苏州',mode:'walk',days:[{id:'d1',nodes:[]}]}]));
        localStorage.setItem('rc.notes.legacy',JSON.stringify([{place:'旧手记',text:'保留',date:'周六'}]));
      });
      await page.goto(origin);
      const library=async()=>{
        await page.getByRole('button',{name:'菜单',exact:true}).click();
        await page.getByRole('button',{name:'我的行程',exact:true}).click();
      };
      await library();
      await page.locator('#modal .choice').filter({hasText:'迁移前行程'}).waitFor();
      await page.locator('#dialog [data-act=close]').click();
      await page.locator('#plan-start textarea').fill('步行去老街拍照');
      await page.getByRole('button',{name:'帮我规划',exact:true}).click();
      await page.getByText('需要从哪里出发？',{exact:true}).waitFor();
      await page.close();page=await context.newPage();await page.goto(origin);
      await page.locator('.plan-edit textarea').fill(text);
      await page.getByRole('button',{name:'提交调整'}).click();
      await until(()=>callbacks.length,'浏览器发起回程查询');
      await page.close();
      hold=false;callbacks.splice(0).forEach(f=>f());
      page=await context.newPage();await page.goto(origin);
      await page.locator('.rc-totals strong').getByText(/16:15/).waitFor();
      await page.locator('.plan-edit textarea').fill('多逛半小时');
      await page.getByRole('button',{name:'提交调整'}).click();
      await page.locator('.rc-totals strong').getByText(/16:45/).waitFor();
      const other=await context.newPage();await other.goto(origin);
      await Promise.all([page,other].map(p=>p.getByRole('button',{name:'采用这份方案'}).click()));
      await Promise.all([page,other].map(p=>p.locator('.hero h2').filter({hasText:'示例老街甲'}).waitFor()));
      await library();
      await page.locator('#dialog[open]').waitFor();
      assert.equal(await page.locator('#modal .choice').filter({hasText:'苏州站往返'}).count(),1);
      await page.locator('#modal .choice').filter({hasText:'迁移前行程'}).click();
      await page.locator('.hero h2').filter({hasText:'迁移前行程'}).waitFor();
      await page.locator('[data-act=menu]').click();
      await page.locator('[data-act=notes]').click();
      await page.getByText('旧手记',{exact:true}).waitFor();
      await other.bringToFront();
      await other.locator('[data-act=node-1]').click();
      const nav=await other.getByRole('link',{name:'用高德打开'}).getAttribute('href');
      assert.equal(new URL(nav).searchParams.get('mode'),'walk');
      assert.equal(new URL(nav).searchParams.get('to'),'120.594,31.318,示例老街甲');
      await other.locator('[data-act=change]').click();
      await other.locator('input[name=note]').fill('手工保留的备注');
      await other.getByRole('button',{name:'保存地点'}).click();
      await other.locator('#trip-view [data-act=planner]').click();
      await other.locator('.plan-edit textarea').fill('少逛半小时');
      await other.getByRole('button',{name:'提交调整'}).click();
      await other.locator('.rc-totals strong').getByText(/16:15/).waitFor();
      await other.getByRole('button',{name:'采用这份方案'}).click();
      await other.locator('#toast').filter({hasText:'已有行程包含更新'}).waitFor();
      assert.deepEqual(errors,[]);
    } finally {await browser.close();}
  });
});
