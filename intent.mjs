import {coord} from './directions.mjs';

export const modes=['car','walk','ride','bus'];
const keywords=[['car',/自驾|开车|开电车|驾车|电动车|纯电/],['ride',/骑行|骑车|自行车/],['bus',/地铁|公交|公共交通/],['walk',/步行|走路/]];
const modeOf=text=>keywords.find(([,re])=>re.test(text))?.[0];
const integer=(v,min,max)=>Number.isInteger(Number(v)) && Number(v)>=min && Number(v)<=max;
const label=v=>typeof v==='string' ? v.trim().slice(0,60) : '';
const numeric=['range','reserve','target','chargeMinutes','stay','limit'];
const timeValue=t=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
const categories=['餐厅','咖啡','商场','景点','老街','充电站','服务区','停车场'];

export function legacyWalk(text,fields) {
  if (fields || /电车|自驾|驾车|开车|会合|汇合|碰头|地铁|公交|骑行|骑车/.test(text)) return false;
  return /老街|历史街区|古街/.test(text) && (/苏州(?:火车)?站/.test(text) || !/从|到.+去/.test(text));
}
export function chinaDate(ms=Date.now()) {
  return new Date(ms+8*3600000).toISOString().slice(0,10);
}
export function times(i) {
  const date=i.date || chinaDate();
  const epoch=t=>Date.parse(date+'T'+t+':00+08:00');
  return {departure:i.time ? epoch(i.time) : Date.now(),deadline:i.deadline ? epoch(i.deadline) : null};
}
export function applyFields(previous,fields) {
  const next=structuredClone(previous);
  if (!fields || typeof fields!=='object') return next;
  for (const k of ['origin','destination','via','city','priority']) {
    if (typeof fields[k]!=='string') continue;
    const name=label(fields[k]);
    if (next[k]!==name) delete next.locations?.[k];
    next[k]=name;
  }
  for (const k of ['time','deadline']) {
    if (!(k in fields)) continue;
    if (fields[k] && !timeValue(fields[k])) throw Error('时间格式应为 14:00');
    next[k]=fields[k] || '';
  }
  if ('date' in fields) {
    if (fields.date && (!/^\d{4}-\d\d-\d\d$/.test(fields.date) || !Number.isFinite(Date.parse(fields.date)))) throw Error('请检查出发日期');
    next.date=fields.date || '';
  }
  if (modes.includes(fields.mode)) next.mode=fields.mode;
  for (const k of numeric) {
    if (!(k in fields)) continue;
    if (fields[k]==='' || fields[k]==null) delete next[k];
    else if (integer(fields[k],k==='reserve'?0:1,5000)) next[k]=Number(fields[k]);
    else throw Error('请检查里程和停留时间');
  }
  for (const k of ['ev','avoid','meeting','along','compare']) if(typeof fields[k]==='boolean') next[k]=fields[k];
  if (Array.isArray(fields.interests)) next.interests=categories.filter(x=>fields.interests.includes(x));
  if (Array.isArray(fields.people)) {
    if (fields.people.length>6) throw Error('每次最多规划 6 人');
    next.people=fields.people.map((p,i)=>{
      const origin=label(p.origin);
      if (previous.people?.[i]?.origin!==origin) delete next.locations?.['person'+i];
      return {name:label(p.name)||'成员'+(i+1),origin,mode:modes.includes(p.mode)?p.mode:'walk',time:timeValue(p.time)?p.time:''};
    });
  }
  if (fields.point) {
    const {key,location,name}=fields.point;
    if (!/^(origin|destination|via|person[0-5])$/.test(key) || !coord(location)) throw Error('地图位置无效');
    next.locations ??= {};
    const place={name:label(name)||'地图选点',location,city:label(fields.point.city)||next.city||'',adcode:label(fields.point.adcode)};
    next.locations[key]=place;
    if (key.startsWith('person')) next.people[Number(key.slice(6))].origin=place.name;
    else next[key]=place.name;
  }
  if(next.ev) next.mode='car';
  return next;
}

function readClock(text,fields) {
  const chinese='零一二三四五六七八九十';
  const times=[...text.replaceAll('两点','二点').matchAll(/(早上|上午|中午|下午|晚上|今晚)?\s*(\d{1,2}|[一二三四五六七八九十])(?:[:：](\d{2})|点(半)?)/g)];
  let pm=false;
  for(const match of times) {
    let h=Number(match[2]) || chinese.indexOf(match[2]);
    if(match[2]==='0'||match[2]==='00') h=0;
    if(match[1]) pm=/下午|中午|晚上|今晚/.test(match[1]);
    if(pm && h<12) h+=12;
    const part=text.slice(match.index+match[0].length).trim();
    const before=text.slice(0,match.index).split(/[，,。]/).at(-1);
    const end=/^(前|到|必须|回|会合|见面|碰头|汇合)/.test(part) || /最迟|截止|赶在/.test(before);
    fields[end?'deadline':'time']=String(h).padStart(2,'0')+':'+(match[3] || (match[4]?'30':'00'));
  }
  if(/明天|明早|明晚/.test(text)) fields.date=chinaDate(Date.now()+86400000);
  if(/后天/.test(text)) fields.date=chinaDate(Date.now()+2*86400000);
  if(/现在出发|立即出发/.test(text)) {fields.time='';fields.date='';}
}

// Local interpretation is also the recovery path when a model is unavailable.
export function parseTrip(text,previous={}) {
  const base={mode:'car',people:[],interests:[],...previous};
  const f={};
  const meeting=/会合|汇合|碰头|聚会|集合|一起吃饭|见面/.test(text) || previous.meeting;
  if (meeting) f.meeting=true;
  const mode=modeOf(text);
  if(mode) f.mode=mode;
  if(/电车|纯电|新能源|续航|充电/.test(text)) f.ev=true;
  const from=text.match(/从\s*([^，,。；\n]{1,42}?)(?=出发|驾车|自驾|开车|开电车|步行|坐地铁|骑行|乘公交|到|去|[，,。；\n]|$)/);
  const to=text.match(/(?:目的地[是为：:]?|开往|前往|开车到|开车去|到达|到|去)\s*([^，,。；\n]+?)(?=会合|集合|碰头|[，,。；\n]|$)/);
  if (from && !meeting) f.origin=from[1];
  if (to && !/^(达|站|哪|几|吃|逛|拍|玩|一个|那里|时)/.test(to[1])) f.destination=to[1];
  const via=text.match(/(?:途经|经过|顺路去|加一站|加到途中)\s*([^，,。；\n]+)/);
  if(via) f.via=via[1];
  if(/取消经停|移除途经/.test(text)) f.via='';
  if (/躲避拥堵|避开拥堵|避堵|绕开堵/.test(text)) f.avoid=true;
  if (/沿途|路上|途中|顺路/.test(text)) f.along=true;
  if (/晚半小时|晚点走|对比|比较时间/.test(text)) f.compare=true;
  if (/少等|等太久/.test(text)) f.priority='少等';
  if (/省时|总耗时/.test(text)) f.priority='总耗时';
  if (/公平|平均|差不多/.test(text)) f.priority='均衡';
  if (/最远|别太远/.test(text)) f.priority='最远';
  const tags=[['餐厅',/吃|餐厅|美食/],['咖啡',/咖啡|喝/],['老街',/老街|古街/],['商场',/逛街|商场|商圈/],['景点',/玩|旅拍|风景|景点/],['停车场',/停车/],['服务区',/服务区/],['充电站',/充电桩|充电站/]];
  const interests=tags.filter(([,re])=>re.test(text)).map(([tag])=>tag);
  if(interests.length) f.interests=[...new Set([...base.interests,...interests])];
  const patterns={
    range:/(?:还能跑|剩余|剩下|还有|续航|能跑)\s*(\d+)|(\d+)\s*(?:公里|km)\s*续航/i,
    reserve:/(?:保留|留出|留)\s*(\d+)/,
    target:/(?:充到|补到|补能后续航|充后续航)\s*(\d+)/,
    chargeMinutes:/充电\s*(\d+)\s*分钟/,
    stay:/(?:停留|逛|休息)\s*(\d+)\s*分钟/,
    limit:/(?:最多|不超过|每人上限)\s*(\d+)\s*分钟/
  };
  for (const [k,re] of Object.entries(patterns)) {
    const m=text.match(re);
    if (m) f[k]=Number(m[1] || m[2]);
  }
  readClock(text,f);
  if (/推迟半小时|晚半小时出发|延后半小时/.test(text) && Object.keys(previous).length) {
    const newDate=new Date(times(base).departure+30*60000+8*3600000).toISOString();
    f.date=newDate.slice(0,10);f.time=newDate.slice(11,16);
  }
  if(meeting) {
    const people=[];
    for(const part of text.split(/[，,；;。\n、]/)) {
      const person=part.trim().match(/^(.{1,8}?)(?:从|在)(.+?)(?:出发)?(步行|开车|自驾|公交|骑行|地铁|骑车|坐地铁|走路)$/);
      if(person) people.push({name:person[1],origin:person[2],mode:modeOf(person[3])});
    }
    if(people.length>=2) f.people=people;
  }
  return applyFields(base,f);
}
