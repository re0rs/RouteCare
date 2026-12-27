import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {parseEnv} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {queryMap,MapError} from './amap.mjs';
import {openTasks} from './tasks.mjs';
import {mapConfig,proxySdk} from './map-service.mjs';

const project = fileURLToPath(new URL('.',import.meta.url));
const root = path.join(project,'web');
const envPath=path.join(project,'.env');
if (process.env.NODE_ENV!=='test' && existsSync(envPath)) {
  const local=parseEnv(await readFile(envPath,'utf8'));
  // An externally supplied endpoint must never inherit the local provider's credentials.
  const external=process.env.ROUTECARE_MODEL_URL!==undefined;
  for(const [name,value] of Object.entries(local)){
    if(external && (name.startsWith('ROUTECARE_MODEL') || name===local.ROUTECARE_MODEL_KEY_ENV))continue;
    process.env[name]??=value;
  }
}
const tasks = openTasks(process.env.ROUTECARE_DB || path.join(project,'.routecare','tasks.sqlite'));
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.svg':'image/svg+xml','.css':'text/css','.webp':'image/webp','.apk':'application/vnd.android.package-archive'};
const allowed = new Set(['search','around','car','walk','ride']);
const server = http.createServer(async(req,res)=>{
  try {
    const u = new URL(req.url,'http://localhost');
    if(u.pathname==='/api/map-config') {
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return res.end(JSON.stringify(mapConfig()));
    }
    if(u.pathname.startsWith('/_AMapService/')) return await proxySdk(req,res,u);
    if (u.pathname==='/api/tasks' || u.pathname.startsWith('/api/tasks/')) return await tasks.handle(req,res,u);
    if (u.pathname.startsWith('/api/')) {
      const name=u.pathname.slice(5);
      if(name==='place'){
        const id=u.searchParams.get('id') || '';
        if(!/^[a-zA-Z0-9_-]{1,48}$/.test(id))throw new MapError('地点编号无效');
        const {pois}=await queryMap('place',{id,show_fields:'navi'});
        const place=pois?.find(p=>p.id===id);
        res.writeHead(place?200:404,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, max-age=60'});
        return res.end(JSON.stringify(place || {error:'没有查到该地点'}));
      }
      if(name==='reverse'){
        const location=u.searchParams.get('location')||'';
        if(!/^-?\d{1,3}(?:\.\d{1,6})?,-?\d{1,2}(?:\.\d{1,6})?$/.test(location))throw new MapError('选点坐标无效');
        const {regeocode}=await queryMap('reverse',{location,extensions:'base'});
        const area=regeocode?.addressComponent || {};
        const city=typeof area.city==='string' && area.city || area.province;
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
        return res.end(JSON.stringify({address:regeocode?.formatted_address || '',adcode:area.adcode || '',city:city || ''}));
      }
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
      if (name==='search') params.show_fields='navi';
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
    if(res.headersSent || res.destroyed) {res.destroy();return;}
    res.writeHead(e.status || (e.code==='ENOENT'?404:e instanceof MapError?503:400),{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:e.code==='ENOENT'?'未找到资源':e.message}));
  }
});
server.listen(Number(process.env.PORT ?? 3000),process.env.HOST || '0.0.0.0',()=>console.log('RouteCare listening on '+server.address().port));
