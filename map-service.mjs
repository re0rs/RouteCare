import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export function mapConfig() {
  return {jsKey:process.env.AMAP_JS_KEY || '',servicePath:process.env.AMAP_JS_SECURITY_CODE?'/_AMapService':null};
}

export async function proxySdk(req,res,url,fetcher=fetch) {
  const config=mapConfig();
  if(!config.jsKey || !config.servicePath) throw Object.assign(Error('JS 地图代理未配置'),{status:503});
  if(req.method!=='GET') throw Object.assign(Error('地图代理仅接受 GET 请求'),{status:405});
  const path=url.pathname.slice(config.servicePath.length);
  if(!/^\/v\d+\/[\w/-]+$/.test(path)) throw Object.assign(Error('未知地图服务'),{status:404});
  const host=path==='/v4/map/styles' || path.startsWith('/v4/map/styles/')?'webapi.amap.com':'restapi.amap.com';
  const target=new URL('https://'+host);
  target.pathname=path;
  target.search=url.search;
  if(target.searchParams.has('key') && target.searchParams.get('key')!==config.jsKey) {
    throw Object.assign(Error('地图 Key 与当前站点不匹配'),{status:400});
  }
  target.searchParams.set('jscode',process.env.AMAP_JS_SECURITY_CODE);
  let upstream;
  try {upstream=await fetcher(target,{redirect:'error',signal:AbortSignal.timeout(10000)});}
  catch {throw Object.assign(Error('高德 JS 地图服务连接失败'),{status:502});}
  if(!upstream.ok) {
    await upstream.body?.cancel();
    throw Object.assign(Error('高德 JS 地图请求失败'),{status:502});
  }
  res.writeHead(200,{'Content-Type':upstream.headers.get('content-type') || 'application/json','Cache-Control':'no-store'});
  if(upstream.body) await pipeline(Readable.fromWeb(upstream.body),res);
  else res.end();
}
