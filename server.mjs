import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {queryMap,MapError} from './amap.mjs';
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
      if (name==='basemap') {
        const {location,zoom,size}=Object.fromEntries(u.searchParams);
        if (!/^-?\d{1,3}(?:\.\d{1,6})?,-?\d{1,2}(?:\.\d{1,6})?$/.test(location) ||
            !/^(?:[1-9]|1[0-7])$/.test(zoom) || !/^\d{2,4}\*\d{2,4}$/.test(size) ||
            size.split('*').some(x=>Number(x)>1024)) throw new MapError('底图参数无效');
        const traffic=u.searchParams.get('traffic')==='1'?'1':'0';
        const image=await queryMap('staticmap',{location,zoom,size,traffic});
        res.writeHead(200,{'Content-Type':image.type,'Cache-Control':'private, max-age=120'});
        return res.end(image.content);
      }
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
    res.writeHead(e.status || (e.code==='ENOENT'?404:e instanceof MapError?503:400),{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:e.code==='ENOENT'?'未找到资源':e.message}));
  }
});
server.listen(Number(process.env.PORT ?? 3000),process.env.HOST || '0.0.0.0',()=>console.log('RouteCare listening on '+server.address().port));
