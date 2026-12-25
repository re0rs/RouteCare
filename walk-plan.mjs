const numeral = '[零〇一二两三四五六七八九十\\d]+';
function number(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  const parts = value.replaceAll('两','二').replaceAll('〇','零').split('十');
  if (parts.length === 2) return (parts[0] ? digits.indexOf(parts[0]) : 1) * 10 + (parts[1] ? digits.indexOf(parts[1]) : 0);
  return digits.indexOf(parts[0]);
}
export function clock(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map(n=>String(n).padStart(2,'0')).join(':');
}
function duration(text) {
  if (/半(?:个)?小时/.test(text)) return 30;
  const m = text.match(new RegExp('('+numeral+')(?:个)?(小时|分钟)'));
  return m ? number(m[1]) * (m[2] === '小时' ? 60 : 1) : null;
}

export function interpret(text, previous = {}) {
  const intent = {...previous};
  let changed = false;
  const set = (key,value) => {intent[key] = value; changed = true;};
  if (/苏州(?:火车)?站/.test(text)) set('station','苏州站');
  if (/老街|历史街区|古街/.test(text)) set('interest','老街');
  const day = text.match(/周[一二三四五六日天]|星期[一二三四五六日天]|今天|明天|后天/);
  if (day) set('day',day[0]);
  let afternoon = false;
  const timePattern = new RegExp('(凌晨|清晨|早上|上午|中午|下午|晚上)?\\s*('+numeral+')(?:[:：](\\d{2})|[点时](半|'+numeral+'分?)?)','g');
  const times = [...text.matchAll(timePattern)];
  for (const [index,m] of times.entries()) {
    // “一小时” is a duration, not a clock reading.
    if (text[m.index - 1] === '小') continue;
    let hour = number(m[2]);
    const minute = m[3] ? Number(m[3]) : m[4] === '半' ? 30 : m[4] ? number(m[4].replace('分','')) : 0;
    const before = text.slice(0,m.index).split(/[，。；,]/).at(-1);
    const after = text.slice(m.index + m[0].length, times[index+1]?.index).split(/[，。；,]/)[0].trim();
    const returning = /^(?:之?前|以?前)?\s*(?:必须|要)?(?:回|返|到站)/.test(after) || /返站|回站|回来|返回|回程|折返/.test(before) || (index > 0 && !/出发/.test(after));
    if (m[1]) afternoon = /下午|中午|晚上/.test(m[1]);
    else if (hour >= 12 || (returning && intent.start >= 720)) afternoon = true;
    if (afternoon && hour < 12 && !m[3]) hour += 12;
    if (hour > 23 || hour < 0 || minute < 0 || minute > 59) throw Error('请用 00:00 到 23:59 表示时刻。');
    set(returning || (times.length === 1 && !previous.end && previous.start != null && !/出发/.test(text)) ? 'end' : 'start', hour * 60 + minute);
  }
  const span = duration(text);
  if (span !== null) {
    if (/提前|推迟|延后/.test(text) && !times.length) {
      const key = /出发/.test(text) ? 'start' : 'end';
      if (intent[key] == null) throw Error('请先给出原来的出发和返站时刻。');
      set(key,intent[key] + (/提前/.test(text) ? -span : span));
    } else if (/逛|停留|游览/.test(text)) {
      const base = intent.stay ?? 60;
      set('stay', /多逛|多停留|延长/.test(text) ? base + span : /少逛|缩短/.test(text) ? base - span : span);
    }
  }
  if (/换一|换个|换条|另一条/.test(text) && previous.chosen) set('exclude',previous.chosen);
  if (/公交|驾车|自驾|骑行|苏州北站|苏州园区站|苏州新区站/.test(text)) throw Error('这一版支持苏州站出发并返回的步行行程。');
  if (previous.station && !changed) throw Error('请说明想调整的内容，例如“多逛半小时”“16:00 前回站”或“换一条老街”。');
  intent.stay ??= 60;
  if (intent.stay <= 0 || intent.start < 0 || intent.end > 1439 || intent.end < 0 || intent.start > 1439) throw Error('请给出当天的有效时刻和大于零的停留时间。');
  return intent;
}

function question(i) {
  if (!i.station) return '从哪里出发并返回？本次可规划苏州站步行往返。';
  if (i.start == null || i.end == null) return i.start == null && i.end == null ? '几点出发，最晚几点回到苏州站？' : i.start == null ? '几点从苏州站出发？' : '最晚几点回到苏州站？';
  if (i.end <= i.start) return '返站需要晚于出发，请重新给出当天的出发和返站时间。';
  if (!i.interest) return '想步行逛老街吗？本次可为你比较附近的老街。';
}
export function places(data) {
  if (!Array.isArray(data.pois)) throw Error('高德地点结果缺少 pois 字段。');
  return data.pois.flatMap(p => {
    if (!p?.name || !/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(p.location)) return [];
    const [lng,lat] = p.location.split(',').map(Number);
    if (Math.abs(lng)>180 || Math.abs(lat)>90) return [];
    const entrance=typeof p.navi?.entr_location==='string' && /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(p.navi.entr_location) ? p.navi.entr_location : '';
    return [{name:p.name,id:p.id || '',location:entrance || p.location,entrance:!!entrance,type:String(p.type || ''),city:String(p.cityname || ''),adcode:String(p.adcode || ''),address:String(p.address || '')}];
  });
}
export function extract(step, data) {
  if (step.tool !== 'walk') return places(data);
  const path = data.route?.paths?.[0];
  const seconds = path?.cost?.duration ?? path?.duration;
  if (!(Number(seconds)>0 && Number(path?.distance)>0)) return null;
  const line=[];
  for (const step of path.steps || []) {
    if (typeof step.polyline!=='string') continue;
    for (const pair of step.polyline.split(';')) {
      if (line.at(-1)===pair || !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(pair)) continue;
      line.push(pair);
    }
  }
  return {minutes:Math.ceil(Number(seconds)/60),meters:Number(path.distance),line};
}

// Discover the next missing piece of evidence from the durable snapshot.
export function decide(job) {
  const i = job.intent, q = question(i);
  if (q) return {status:'question', message:q};
  function lookup(key, tool, params, message) {
    const record = job.evidence[key];
    return record && Date.now()-record.at < 30*60_000 ? {value:record.value, at:record.at} : {step:{key,tool,params}, message};
  }
  const stations = lookup('station','search',{keywords:'苏州站',region:'320500',city_limit:'true',page_size:'12',show_fields:'navi'},'正在高德确认苏州站');
  if (stations.step) return stations;
  const matches = stations.value.filter(p=> (!p.city || p.city.includes('苏州')) && /^(苏州站|苏州火车站)([（(].*[）)])?$/.test(p.name));
  const exact=matches.filter(p=>p.name===i.station);
  const station = matches.find(p=>p.location === i.stationLocation) || (exact.length===1 ? exact[0] : matches.length===1 ? matches[0] : null);
  if (!station && matches.length) return {status:'question', message:'请选择出发和返程使用的车站位置。',choices:matches};
  if (!station) return {status:'partial',message:'高德没有返回可确认的苏州站位置，请稍后重新查询。'};
  const nearby = term => lookup('around:'+station.location+':'+term,'around',{location:station.location,keywords:term,radius:'5000',page_size:'20',show_fields:'navi'},'正在查找苏州站附近的'+term);
  let result = nearby('老街');
  if (result.step) return result;
  const streets = rows=>rows.filter(p=>(!p.city || p.city.includes('苏州')) && /老街|古街|历史街区|文化街区|山塘街|平江路|历史文化街|步行街/.test(p.name) && !/餐饮服务|购物服务|住宿服务|公司企业|停车场|公共厕所/.test(p.type) && !/停车场|售票处|厕所|码头/.test(p.name) && p.location !== station.location);
  let candidates = streets(result.value);
  if (candidates.length < 2) {
    result = nearby('历史文化街区');
    if (result.step) return result;
    candidates = candidates.concat(streets(result.value));
  }
  candidates = [...new Map(candidates.map(p=>[p.location,p])).values()].slice(0,3).filter(p=>p.location!==i.exclude);
  if (!candidates.length) return {status:'partial',message:'本轮检索未找到符合要求的老街候选。'};
  const options = [];
  for (const place of candidates) {
    const legs = [];
    for (const [origin,destination,label] of [[station,place,'去程'],[place,station,'回程']]) {
      const params={origin:origin.location,destination:destination.location,show_fields:'cost,polyline'};
      if (origin.id) params.origin_id=origin.id;
      if (destination.id) params.destination_id=destination.id;
      const leg = lookup('walk:'+origin.location+'>'+destination.location,'walk',params,'正在核算'+place.name+'的'+label);
      if (leg.step) return leg;
      legs.push(leg.value && {...leg.value,at:leg.at});
    }
    const [out,back] = legs;
    const arrival = out && back ? i.start + out.minutes + i.stay + back.minutes : null;
    options.push({place,out,back,arrival,slack:arrival == null ? null : i.end-arrival});
  }
  const feasible = options.filter(o=>o.slack != null && o.slack >= 0).sort((a,b)=>b.slack-a.slack || a.place.name.localeCompare(b.place.name,'zh'));
  const draft = {station,options,best:feasible[0] || null};
  if (draft.best) return {status:'ready',draft,message:'方案已好，按往返步行耗时选出推荐。'};
  if (options.some(o=>o.slack == null)) return {status:'partial',draft,message:'部分路段缺少有效步行结果，暂时无法确认能否按时回站。'};
  return {status:'conflict',draft,message:'按当前停留时间，已查候选最快也会晚到 '+(-Math.max(...options.map(o=>o.slack)))+' 分钟。可缩短停留或调整返站时限。'};
}
