// Public transport uses one provider endpoint. Identify the vehicle by the
// line's type, never by the name of a stop it serves.
export function vehicleKind(type='',name=''){
  const line=String(name).split(/[（(]/)[0];
  if(/地铁|轻轨|轨道交通|磁悬浮/.test(type))return 'metro';
  if(/公交|巴士|公共汽车|专线|无轨电车/.test(type))return 'bus';
  if(/轮渡|渡船/.test(type))return 'ferry';
  if(/地铁|轻轨|轨道交通|磁悬浮/.test(line))return 'metro';
  if(/路|公交|巴士|专线/.test(line))return 'bus';
  return 'transit';
}
const names={metro:'地铁',bus:'公交',walk:'步行',taxi:'出租车',rail:'火车',ferry:'轮渡',transit:'公共交通'};
export function transitLabel(leg){
  if(leg?.transitLabel)return leg.transitLabel;
  const kinds=leg?.segments?.map(s=>s.kind) ??
    leg?.transfers?.map(t=>vehicleKind('',t.split(' → ')[1]||t)) ?? [];
  const vehicles=[...new Set(kinds.filter(k=>k!=='walk').map(k=>names[k]||names.transit))];
  return vehicles.join('＋') || (kinds.length?'步行':'公共交通');
}
export const lineName=s=>s.name?.split(/[（(]/)[0] || names[s.kind] || names.transit;
export function segmentColor(s){
  if(s.kind==='metro')return /^#[a-f\d]{6}$/i.test(s.color)?s.color:'#6755c5';
  return {bus:'#1672ce',walk:'#52647c',taxi:'#ad690c',rail:'#7449a9'}[s.kind]||'#087c89';
}
