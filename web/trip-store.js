import {read} from './model.js';

const database = new Promise((resolve,reject)=>{
  const open=indexedDB.open('routecare-trips',1);
  open.onupgradeneeded=()=>{
    const store=open.result.createObjectStore('trips',{keyPath:'id'});
    const legacy=read('trips',[]);
    for (const trip of legacy) store.put({...trip,version:1});
  };
  open.onsuccess=()=>resolve(open.result);
  open.onerror=()=>reject(Error('无法打开本机行程库，请检查浏览器存储权限。'));
});
async function transaction(mode, operation) {
  const db=await database;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('trips',mode);
    let result, error;
    tx.oncomplete=()=>resolve(result);
    tx.onabort=()=>reject(error || tx.error || Error('保存行程失败'));
    operation(tx.objectStore('trips'),v=>{result=v;},message=>{error=Error(message);tx.abort();});
  });
}
export const loadTrips=()=>transaction('readonly',(store,done)=>{
  const request=store.getAll();
  request.onsuccess=()=>done(request.result);
});
export const saveTrip=trip=>transaction('readwrite',(store,done,fail)=>{
  const request=store.get(trip.id);
  request.onsuccess=()=>{
    const version=request.result?.version ?? 0;
    if (version!==(trip.version ?? 0)) return fail('另一标签页已修改此行程，请刷新后再编辑。');
    const updated={...trip,version:version+1};
    store.put(updated);done(updated);
  };
});
export const adoptTrip=trip=>transaction('readwrite',(store,done,fail)=>{
  const request=store.get(trip.id);
  request.onsuccess=()=>{
    const current=request.result;
    if (current?.plannerRev===trip.plannerRev && (current.routeChoice??0)===(trip.routeChoice??0)) return done(current);
    if (current && (current.version!==current.adoptedVersion || current.plannerRev>trip.plannerRev)) return fail('已有行程包含更新，请保留当前编辑，重新创建委托。');
    const version=(current?.version ?? 0)+1;
    const updated={...trip,version,adoptedVersion:version};
    store.put(updated);done(updated);
  };
});
