const services = {
  reverse:'../v3/geocode/regeo', search: 'place/text', around: 'place/around', place:'place/detail', walk: 'direction/walking',
  car: 'direction/driving', ride: 'direction/bicycling', bus:'direction/transit/integrated',
  forecast:'../v4/etd/driving', staticmap:'../v3/staticmap',lineColors:'../v3/bus/lineid',
  weather:'../v3/weather/weatherInfo'
};

export class MapError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

export async function queryMap(tool, params, signal) {
  if (!Object.hasOwn(services, tool)) throw new MapError('未知地图工具');
  if (!process.env.AMAP_WEB_KEY) throw new MapError('请在服务端配置 AMAP_WEB_KEY 后重试。');
  const base = process.env.NODE_ENV === 'test' && process.env.AMAP_TEST_URL || 'https://restapi.amap.com/v5/';
  const url = new URL(services[tool], base);
  url.search = new URLSearchParams({...params, key: process.env.AMAP_WEB_KEY});
  let response, data;
  try {
    response = await fetch(url, {signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])])});
    if (response.ok && tool==='staticmap' && response.headers.get('content-type')?.startsWith('image/')) {
      return {type:response.headers.get('content-type'),content:Buffer.from(await response.arrayBuffer())};
    }
    if (response.ok) data = await response.json();
  } catch {
    throw new MapError('高德请求中断或超时', true);
  }
  if (!response.ok) throw new MapError('高德服务返回 HTTP ' + response.status, response.status === 429 || response.status >= 500);
  if (tool==='forecast' && String(data?.errcode)==='0') return data;
  if (data?.status !== '1' || tool==='forecast' || tool==='staticmap') {
    const code = String(data?.infocode ?? data?.errcode ?? '未知');
    if (tool==='forecast' && code==='10012') throw Object.assign(new MapError('高德未来驾车规划未开通（10012）'),{code});
    throw new MapError('高德服务返回 ' + code, ['10004','10015','10016','10021','10019','10020'].includes(code));
  }
  return data;
}
