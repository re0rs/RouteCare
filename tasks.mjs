import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {queryMap} from './amap.mjs';
import {planMission,queryBudget} from './agents.mjs';
import {mapSnapshot} from './conversation.mjs';
import {agentTools,consultModel,modelEnabled,modelName,modelTimeout} from './model-client.mjs';
import {applyFields,emptyIntent} from './intent.mjs';
import {extractMap} from './directions.mjs';

const failure = (message, status=400) => Object.assign(new Error(message),{status});
const uuid = /^[0-9a-f-]{36}$/i;
const leaseMs = process.env.NODE_ENV === 'test' ? 5000 : 32000;
function view(job) {
  const {evidence,changes,attempts,modelInput,manual,undo,context,mapContext,...visible}=job;
  return {...visible,canUndo:!!undo,completed:Object.keys(evidence).length};
}
// Old rule-generated jobs are never auto-submitted to a new provider.
function readJob(row) {
  const job=JSON.parse(row.data);
  if(job.engine==='agent-v1') return job;
  return {id:job.id,text:job.text,rev:job.rev,status:'blocked',engine:'archive',mission:true,
    demo:!!job.demo,intent:emptyIntent(),evidence:{},attempts:{},changes:[],history:[],
    message:'历史规划已归档。请确认原始需求后重新提交给 Agent。'};
}
function applyDecision(job, decision) {
  job.status = decision.status || 'running';
  job.message = decision.message;
  job.choices = decision.choices;
  job.choiceKey = decision.choiceKey;
  job.draft = decision.draft;
  job.places = decision.places;
  if(!job.modelInput)delete job.mapContext;
  if(job.intent.nearby)delete job.preview;
  if(!decision.step) {
    delete job.preview;
    if(['ready','question','conflict','partial'].includes(job.status)) {
      job.history=[...(job.history||[]),{role:'assistant',text:job.message}].slice(-12);
    }
  }
}
async function body(req) {
  let size = 0, chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 8192) throw failure('请求内容过长',413);
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw failure('无效的 JSON'); }
}

export function openTasks(filename) {
  mkdirSync(dirname(filename),{recursive:true});
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, owner TEXT NOT NULL, request TEXT NOT NULL, updated INTEGER NOT NULL, due INTEGER, lease TEXT, version INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(owner,request)); CREATE INDEX IF NOT EXISTS tasks_due ON tasks(due)');
  const select = db.prepare('SELECT * FROM tasks WHERE owner=? AND id=?');
  const update = db.prepare('UPDATE tasks SET data=?, updated=?, due=?, lease=?,version=version+1 WHERE id=? AND version=?');
  function write(row, job, due=null, lease=null) {
    return update.run(JSON.stringify(job),Date.now(),due,lease,row.id,row.version).changes === 1;
  }
  const aborters = new Map();
  async function advance(row) {
    const job=readJob(row);
    if(job.engine==='archive') {write(row,JSON.parse(row.data));return;}
    const decision=planMission(job);
    applyDecision(job,decision);
    if (!decision.step) { write(row,job); return; }
    const {key,tool,params,role,label,optional} = decision.step;
    const attempt = (job.attempts[key] || 0) + 1;
    if (job.budget <= 0 || attempt > 3) {
      job.status='blocked';
      job.message='本轮查询次数已用完，可重试未完成的步骤。';
      write(row,job);
      return;
    }
    job.attempts[key]=attempt;
    job.budget--;
    const lease = randomUUID();
    // Prevent another worker from claiming a live request with a longer configured timeout.
    const duration=agentTools.has(tool)?Math.max(leaseMs,modelTimeout()+1000):leaseMs;
    if (!write(row,job,Date.now()+duration,lease)) return;
    const controller = new AbortController();
    aborters.set(row.id,controller);
    let due = Date.now()+150;
    try {
      if (agentTools.has(tool)) {
        const value=await consultModel(decision.step,controller.signal);
        job.evidence[key]={at:Date.now(),value};
      } else {
        const data=await queryMap(tool,params,controller.signal);
        const value=extractMap(decision.step,data);
        job.evidence[key] = {at:Date.now(),value};
      }
    } catch (e) {
      const retry = e.retryable && attempt < 3 && job.budget > 0;
      if (optional && !retry) {
        const error=e.message;
        job.evidence[key]={at:Date.now(),value:null,error,code:e.code};
      } else {
        job.status = retry ? 'retrying' : 'blocked';
        job.message = decision.message+'：'+e.message+(retry?'，稍后自动重试。':'');
        due = retry ? Date.now()+1000*2**attempt : null;
      }
    } finally {
      if (aborters.get(row.id) === controller) aborters.delete(row.id);
    }
    if(role && job.evidence[key]) job.trace=[...(job.trace||[]).slice(-39),{rev:job.rev,role,label,tool,at:Date.now(),error:job.evidence[key].error}];
    // Revision changes, cancellation and expired/reclaimed leases increment version.
    write({...row,version:row.version+1},job,due);
  }
  const worker = setInterval(()=>{
    if (aborters.size >= 3) return;
    const row = db.prepare('SELECT * FROM tasks WHERE due <= ? ORDER BY due LIMIT 1').get(Date.now());
    if (row) advance(row).catch(e=>{
      const job = JSON.parse(row.data);
      job.status='blocked'; job.message='规划步骤执行失败，请重试。';
      write(row,job);
      console.error('Planning step failed:', e.name);
    });
  },100);
  worker.unref();
  const expiry = setInterval(()=>db.prepare('DELETE FROM tasks WHERE updated < ?').run(Date.now()-24*3600_000),60000);
  expiry.unref();

  async function handle(req,res,url) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    if (req.headers.origin && req.headers.origin !== 'http://'+req.headers.host && req.headers.origin !== 'https://'+req.headers.host) throw failure('来源不匹配',403);
    let owner = /(?:^|;\s*)rc_session=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (!owner) {
      owner=randomUUID();
      res.setHeader('Set-Cookie','rc_session='+owner+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000'+(req.socket.encrypted || req.headers['x-forwarded-proto']==='https' ? '; Secure':''));
    }
    const [, , ,id,action,extra] = url.pathname.split('/');
    if (extra || (id && !uuid.test(id))) throw failure('未找到委托',404);
    const send = value => res.end(JSON.stringify(value));
    if (req.method==='GET' && !id) {
      const jobs = db.prepare('SELECT data FROM tasks WHERE owner=? ORDER BY updated DESC').all(owner).map(r=>{
        const job=readJob(r);
        if (url.searchParams.has('brief')) return {id:job.id,text:job.text,status:job.status,rev:job.rev,engine:job.engine};
        return view(job);
      });
      return send({configured:!!process.env.AMAP_WEB_KEY,model:modelEnabled(),modelName:modelName(),jobs});
    }
    if (req.method==='POST' && !req.headers['content-type']?.startsWith('application/json')) throw failure('需要 JSON 请求',415);
    if (!id && req.method==='POST') {
      const f = await body(req);
      if(f.demo) throw failure('不支持示例模式');
      if (!uuid.test(f.requestId) || typeof f.text!=='string' || !f.text.trim() || f.text.length>600) throw failure('请输入 1 到 600 字的委托。');
      const prior = db.prepare('SELECT data FROM tasks WHERE owner=? AND request=?').get(owner,f.requestId);
      if (prior) return send(view(JSON.parse(prior.data)));
      if (db.prepare('SELECT count(*) AS n FROM tasks WHERE owner=?').get(owner).n >= 50) throw failure('请先删除已完成的委托。');
      const now=Date.now();
      const intent=applyFields(emptyIntent(),f.fields);
      const direct=f.direct===true;
      if(direct && (!intent.origin || !intent.destination || !intent.mode || intent.meeting || intent.discovery ||
        intent.ev || intent.roundTrip || intent.via)) throw failure('手动算路需要明确的起点、终点和交通方式。');
      const job={id:randomUUID(),rev:1,text:f.text.trim(),mission:true,engine:'agent-v1',direct,
        intent,modelInput:direct?null:f.text.trim(),manual:f.fields,created:now,mapContext:direct?{}:mapSnapshot(f.mapContext),
        status:'running',message:direct?'正在向高德查询路线':'正在提交给规划 Agent',budget:queryBudget,attempts:{},evidence:{},changes:[],history:[]};
      db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,NULL,1,?)').run(job.id,owner,f.requestId,now,now,JSON.stringify(job));
      return send(view(job));
    }
    const f = req.method==='POST' ? await body(req) : {};
    const row = select.get(owner,id || '');
    if (!row) throw failure('未找到委托，可能已过期。',404);
    const job=readJob(row);
    if (req.method==='GET' && !action) return send(view(job));
    if (req.method==='DELETE' && !action) {
      db.prepare('DELETE FROM tasks WHERE id=? AND owner=?').run(id,owner);
      aborters.get(id)?.abort();
      return send({deleted:true});
    }
    if(job.engine==='archive') throw failure('历史任务已归档，请重新提交需求。',409);
    if (req.method!=='POST' || !action) throw failure('未知操作',405);
    if (!uuid.test(f.requestId)) throw failure('缺少操作标识');
    if (job.changes.includes(f.requestId)) return send(view(job));
    if (job.rev!==f.rev) throw failure('方案已更新，请查看最新版本。',409);
    if (job.status==='cancelled') throw failure('本次规划已取消。',409);
    const chosen=(job.direct||job.draft?.options[f.routeChoice]?.journey) && Number.isInteger(f.routeChoice) && job.draft?.options[f.routeChoice]
      ? f.routeChoice : job.draft?.recommendation;
    const prev=job.draft?.options[chosen];
    if(prev) {
      job.preview={rev:job.rev,option:prev};
      if((job.direct||prev.journey) && job.context) job.context.selected=chosen;
    }
    let due = Date.now();
    if (['revise','undo','refresh'].includes(action)) {
      if (action==='undo') {
        if (!job.undo) throw failure('没有可恢复的版本');
        Object.assign(job,job.undo);job.undo=null;job.lastEdit='恢复上一版';
      } else if (action==='revise') {
        if(f.text && (typeof f.text!=='string'||f.text.length>600)) throw failure('调整要求最多 600 字');
        job.undo={direct:job.direct,intent:job.intent,modelInput:job.modelInput,manual:job.manual,context:job.context,history:job.history,mapContext:job.mapContext};
        if(f.location) {
          const place=job.choices?.find(p=>p.location===f.location);
          if(!place) throw failure('请重新确认地点');
          job.intent=applyFields(job.intent,{point:{...place,key:job.choiceKey}});
          job.lastEdit='已选择 '+place.name;
        } else {
          if(!f.text?.trim() && !f.fields) throw failure('请提供调整内容。');
          job.intent=applyFields(job.intent,f.fields);
          if(f.text?.trim() || job.intent.ev || job.intent.meeting || job.intent.discovery)job.direct=false;
          if(f.text?.trim()) {
            if(job.modelInput) job.history=[...job.history,{role:'user',text:job.modelInput}].slice(-12);
            job.modelInput=f.text.trim();
            job.mapContext=mapSnapshot(f.mapContext);
          }
          job.manual=f.fields;
          job.lastEdit=f.text||'已更新出行条件';
        }
      } else {
        for(const [key,e] of Object.entries(job.evidence)) {
          if(/^(car|forecast|bus|around|weather):/.test(key) || e.error) delete job.evidence[key];
        }
      }
      if(prev) job.previous={name:prev.place.name,latest:prev.latest,total:prev.total};
      job.attempts={};job.budget=queryBudget;job.status='running';job.message='正在校验行程与路况';
    } else if (action==='retry') {
      if (!['blocked','partial','ready','conflict'].includes(job.status)) throw failure('当前无需重试',409);
      for (const [k,e] of Object.entries(job.evidence)) if (e.value==null || Array.isArray(e.value) && !e.value.length || agentTools.has(k.split(':')[0])) delete job.evidence[k];
      job.attempts={};job.budget=queryBudget;job.status='running';job.message='正在继续核算';
    } else if (action==='cancel') {
      due=null;job.status='cancelled';job.message='规划已取消';delete job.preview;
    } else throw failure('未知操作',404);
    // A model decision belongs to one revision. Only map evidence can be reused.
    for(const k of Object.keys(job.evidence)) if(agentTools.has(k.split(':')[0])) delete job.evidence[k];
    job.revisionAt=Date.now();
    job.rev++;job.choices=null;job.draft=null;job.places=null;
    job.changes=[...job.changes.slice(-49),f.requestId];
    if (!write(row,job,due)) throw failure('状态已更新，请重试。',409);
    aborters.get(id)?.abort();
    return send(view(job));
  }
  return {handle,close(){clearInterval(worker);clearInterval(expiry);for(const c of aborters.values()) c.abort();}};
}
