import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {decide, extract, interpret} from './walk-plan.mjs';
import {exampleResponse, queryMap} from './amap.mjs';

const failure = (message, status=400) => Object.assign(new Error(message),{status});
const uuid = /^[0-9a-f-]{36}$/i;
const leaseMs = process.env.NODE_ENV === 'test' ? 1500 : 15000;
function view(job) {
  const {evidence,changes,attempts,...visible} = job;
  if (visible.draft) {
    // Geometry is only needed for the recommended itinerary.
    visible.draft={...visible.draft,options:visible.draft.options.map(o=>({...o,
      out:o.out && {minutes:o.out.minutes},back:o.back && {minutes:o.back.minutes}}))};
  }
  return {...visible,completed:Object.keys(evidence).length};
}
function applyDecision(job, decision) {
  job.status = decision.status || 'running';
  job.message = decision.message;
  job.choices = decision.choices;
  job.draft = decision.draft;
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
    const job = JSON.parse(row.data);
    const decision = decide(job);
    applyDecision(job,decision);
    if (!decision.step) { write(row,job); return; }
    const {key,tool,params} = decision.step;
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
    if (!write(row,job,Date.now()+leaseMs,lease)) return;
    const controller = new AbortController();
    aborters.set(row.id,controller);
    let due = Date.now();
    try {
      const data = job.demo ? exampleResponse(tool,params) : await queryMap(tool,params,controller.signal);
      job.evidence[key] = {at:Date.now(),value:extract(decision.step,data)};
    } catch (e) {
      const retry = e.retryable && attempt < 3 && job.budget > 0;
      job.status = retry ? 'retrying' : 'blocked';
      job.message = decision.message+'：'+e.message+(retry?'，稍后自动重试。':'');
      due = retry ? Date.now()+1000*2**attempt : null;
    } finally {
      if (aborters.get(row.id) === controller) aborters.delete(row.id);
    }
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
      const jobs = db.prepare('SELECT data FROM tasks WHERE owner=? ORDER BY updated DESC').all(owner).map(r=>view(JSON.parse(r.data)));
      return send({configured:!!process.env.AMAP_WEB_KEY,jobs});
    }
    if (req.method==='POST' && !req.headers['content-type']?.startsWith('application/json')) throw failure('需要 JSON 请求',415);
    if (!id && req.method==='POST') {
      const f = await body(req);
      if (!uuid.test(f.requestId) || typeof f.text!=='string' || !f.text.trim() || f.text.length>600) throw failure('请输入 1 到 600 字的委托。');
      const prior = db.prepare('SELECT data FROM tasks WHERE owner=? AND request=?').get(owner,f.requestId);
      if (prior) return send(view(JSON.parse(prior.data)));
      if (db.prepare('SELECT count(*) AS n FROM tasks WHERE owner=?').get(owner).n >= 50) throw failure('请先删除已完成的委托。');
      const job = {id:randomUUID(),rev:1,text:f.text.trim(),intent:interpret(f.text),demo:f.demo===true,status:'running',message:'已收到委托',budget:24,attempts:{},evidence:{},changes:[]};
      const now=Date.now();
      db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,NULL,1,?)').run(job.id,owner,f.requestId,now,now,JSON.stringify(job));
      return send(view(job));
    }
    const f = req.method==='POST' ? await body(req) : {};
    const row = select.get(owner,id || '');
    if (!row) throw failure('未找到委托，可能已过期。',404);
    const job = JSON.parse(row.data);
    if (req.method==='GET' && !action) return send(view(job));
    if (req.method==='DELETE' && !action) {
      db.prepare('DELETE FROM tasks WHERE id=? AND owner=?').run(id,owner);
      aborters.get(id)?.abort();
      return send({deleted:true});
    }
    if (req.method!=='POST' || !action) throw failure('未知操作',405);
    if (!uuid.test(f.requestId)) throw failure('缺少操作标识');
    if (job.changes.includes(f.requestId)) return send(view(job));
    if (job.rev!==f.rev) throw failure('方案已更新，请查看最新版本。',409);
    if (job.status==='cancelled') throw failure('本次规划已取消。',409);
    let due = Date.now();
    if (action==='revise') {
      if (job.draft?.best) {
        const {place,arrival}=job.draft.best;
        job.previous={name:place.name,arrival,stay:job.intent.stay};
      }
      if (f.location && job.choices?.some(c=>c.location===f.location)) job.intent.stationLocation=f.location;
      else {
        if (typeof f.text!=='string' || !f.text.trim() || f.text.length>600) throw failure('请输入调整要求。');
        job.intent=interpret(f.text,{...job.intent,chosen:job.draft?.best?.place.location});
        job.lastEdit=f.text.trim();
      }
      job.budget=24; job.attempts={};
      job.status='running'; job.message='正在按新要求重新核算';
    } else if (action==='retry') {
      if (!['blocked','partial','ready','conflict'].includes(job.status)) throw failure('当前无需重试',409);
      for (const [k,e] of Object.entries(job.evidence)) if (e.value==null || Array.isArray(e.value) && !e.value.length || job.status==='partial' && !job.draft) delete job.evidence[k];
      job.attempts={};job.budget=24;job.status='running';job.message='正在继续核算';
    } else if (action==='cancel') {
      due=null;job.status='cancelled';job.message='规划已取消';
    } else throw failure('未知操作',404);
    job.rev++;job.choices=null;job.draft=null;
    job.changes=[...job.changes.slice(-49),f.requestId];
    if (!write(row,job,due)) throw failure('状态已更新，请重试。',409);
    aborters.get(id)?.abort();
    return send(view(job));
  }
  return {handle,close(){clearInterval(worker);clearInterval(expiry);for(const c of aborters.values()) c.abort();}};
}
