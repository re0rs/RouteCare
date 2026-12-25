import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {queryMap} from './amap.mjs';
import {openTasks} from './tasks.mjs';

const project = fileURLToPath(new URL('.',import.meta.url));
const root = path.join(project,'web');
if (existsSync(path.join(project,'.env'))) process.loadEnvFile(path.join(project,'.env'));
const tasks = openTasks(process.env.ROUTECARE_DB || path.join(project,'.routecare','tasks.sqlite'));
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.svg':'image/svg+xml','.css':'text/css','.webp':'image/webp','.apk':'application/vnd.android.package-archive'};
const allowed = new Set(['search','around','car','walk','ride']);
const server = http.createServer(async(req,res)=>{
  try {
    const u = new URL(req.url,'http://localhost');
    if (u.pathname==='/api/tasks' || u.pathname.startsWith('/api/tasks/')) return await tasks.handle(req,res,u);
    if (u.pathname.startsWith('/api/')) {
      const name=u.pathname.slice(5);
      if (!allowed.has(name)) throw Object.assign(Error('未知接口'),{status:404});
      const params={};
      for (const k of ['keywords','location','region','origin','destination','cartype']) if (u.searchParams.has(k)) params[k]=u.searchParams.get(k).slice(0,150);
      if (name==='around') params.radius='4000';
      if (['car','walk','ride'].includes(name)) params.show_fields='cost,polyline';
      const data=await queryMap(name,params);
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify(data));
    }
    const file = path.resolve(root,'.'+decodeURIComponent(u.pathname==='/'?'/index.html':u.pathname));
    if (!file.startsWith(root+path.sep)) throw Object.assign(Error('路径无效'),{status:404});
    const content=await readFile(file);
    res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');
    res.end(content);
  } catch(e) {
    res.writeHead(e.status || (e.code==='ENOENT'?404:e.name==='MapError'||e.retryable!==undefined?503:400),{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:e.code==='ENOENT'?'未找到资源':e.message}));
  }
});
server.listen(Number(process.env.PORT ?? 3000),process.env.HOST || '0.0.0.0',()=>console.log('RouteCare listening on '+server.address().port));
