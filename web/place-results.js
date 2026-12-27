import {button} from './ui.js';
import {linkPoi,poiInfo,poiSymbol} from './poi.js';

export function addressOf(place){
  const area=place.district || place.city;
  return [area && !place.address?.includes(area)?area:'',place.address].filter(Boolean).join(' ');
}

export function placeRow(place,choose,index){
  const row=button('',choose,'place-row');
  const name=document.createElement('strong'),address=document.createElement('small');
  name.textContent=(index==null?'':(index+1)+' · ')+place.name;
  const {label,distance}=poiInfo(place);
  address.textContent=[label,addressOf(place)].filter(Boolean).join(' · ');
  row.append(poiSymbol(place),name,address);
  linkPoi(row,[place],'row');
  if(distance){
    const meters=document.createElement('span');
    meters.className='place-distance';meters.textContent=distance;
    row.append(meters);
  }
  return row;
}

export function showPlaces(board,job,browse,reference,reveal){
  const {center,items,keywords,radius}=job.places;
  const list=document.createElement('section');
  list.className='assistant-places';
  const summary=document.createElement('p');
  const range=radius>=1000?radius/1000+' 公里':radius+' 米';
  summary.textContent=center.name+' · '+range+'内 · '+keywords.join('、');
  list.append(summary);
  if(job.intent.workflow==='charge' && items.length){
    const note=document.createElement('small');
    note.textContent='实时空枪和开放状态请到站前核实。';
    list.append(note);
  }
  if(!items.length){
    const empty=document.createElement('p');
    empty.className='empty';empty.textContent=job.message;
    list.append(empty);
  }
  const tools=document.createElement('div');
  tools.className='place-actions';
  const rows=items.map((place,n)=>placeRow(place,()=>pick(n),n));
  rows.forEach(row=>row.setAttribute('aria-expanded','false'));
  list.append(...rows);board.append(list);
  const scene=browse.showPlaces(job.places,pick);
  function pick(index){
    const place=items[index],row=rows[index];
    if(!place)return;
    rows.forEach((r,n)=>r.setAttribute('aria-expanded',String(n===index)));
    tools.replaceChildren(
      button('从这出发',()=>browse.setPlace(place,'origin'),'outline'),
      button('去这里',()=>browse.setPlace(place,'destination'),'primary'),
      button('引用',()=>reference('第 '+(index+1)+' 家 · '+place.name,place),'quiet'));
    row.after(tools);
    reveal();scene.select(index);
    tools.scrollIntoView({block:'nearest'});
  }
  return scene;
}
