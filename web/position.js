import {read,save} from './model.js';
import {loadMapSdk} from './sdk-map.js';

export const validLocation=value=>typeof value==='string' && /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(value)
  && value.split(',').every((v,k)=>Math.abs(Number(v))<=(k?85:180));

// Only converted device fixes belong here. The last browsed map center is unrelated.
const cacheKey='map.position';
export function cachedPosition(){
  const fix=read(cacheKey,null);
  if(!validLocation(fix?.location) || !Number.isFinite(fix.at) || fix.at<=0 || fix.at>Date.now())return null;
  return {name:'上次定位',location:fix.location,at:fix.at,cached:true};
}

export async function currentPosition(){
  if(!navigator.geolocation)throw Error('浏览器不支持定位');
  const [sdk,position]=await Promise.all([
    loadMapSdk(),
    new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,
      {enableHighAccuracy:true,timeout:9000,maximumAge:0}))
  ]);
  const {longitude,latitude}=position.coords;
  if(!sdk?.convertFrom || !validLocation([longitude,latitude].join(',')))throw Error('无法转换定位坐标');
  const location=await new Promise((resolve,reject)=>{
    const timer=setTimeout(reject,6000);
    sdk.convertFrom([longitude,latitude],'gps',(status,data)=>{
      clearTimeout(timer);
      const point=data?.locations?.[0];
      if(status!=='complete' || !point)return reject();
      try{
        resolve([point.getLng(),point.getLat()].map(n=>n.toFixed(6)).join(','));
      }catch(error){reject(error);}
    });
  });
  if(!validLocation(location))throw Error('定位坐标无效');
  const fix={location,at:Date.now()};
  try{save(cacheKey,fix);}catch{/* A storage restriction should not discard a valid live fix. */}
  return {...fix,name:'我的位置',cached:false};
}
