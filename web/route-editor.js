import {button,icon,symbol} from './ui.js';
import {maxWaypoints,travelLabels,travelModes,waypointKey,legColors} from './itinerary.js';

const images={car:'car',bus:'tram-front',ride:'bike',walk:'footprints',auto:'sparkles'};

export function routeEditor({browse,mode,selectMode,showMode,expand,notify,plan,initial}){
  const form=document.createElement('form');
  form.className='route-edit';
  let multi=!!initial?.legModes?.length;
  const via=[];
  const modeOptions=travelModes.map(k=>'<option value="'+k+'">'+travelLabels[k]+'</option>').join('');
  form.innerHTML='<div class="route-stops"></div><div class="route-tools">'+
    '<button type="button" class="add-stop">'+icon('plus')+'添加途经点</button>'+
    '<button type="button" class="multi-toggle">'+icon('route')+'多程模式</button></div>'+
    '<div class="transport">'+travelModes.map(k=>'<label><input type="radio" name="mode" value="'+k+'">'+
      icon(images[k])+(k==='auto'?'智能':travelLabels[k])+'</label>').join('')+'</div>'+
    '<button class="primary">规划路线</button>';
  const stops=form.querySelector('.route-stops'),toggle=form.querySelector('.multi-toggle'),add=form.querySelector('.add-stop');
  const radios=form.querySelector('.transport');
  function row(key,name='',stay=0,choice='auto'){
    const node=document.createElement('div');
    node.className='route-stop';
    const intermediate=key!=='origin' && key!=='destination';
    node.innerHTML=(key==='origin'?'':'<label class="leg-mode"><span></span><select>'+modeOptions+'</select></label>')+
      '<div class="address-field"><span></span><input maxlength="60" autocomplete="off" required>'+
      symbol('map-pin','地图选点','pick-stop')+'</div>';
    const input=node.querySelector('input'),select=node.querySelector('select');
    if(select){select.value=choice;select.onchange=updateMode;}
    const item={node,input,select,key};
    input.value=name;
    input.oninput=()=>{input.dataset.edited='true';browse.clear(item.key);};
    node.querySelector('.pick-stop').onclick=()=>browse.startPick(item.key);
    if(intermediate){
      const actions=document.createElement('div');
      actions.className='stop-tools';
      actions.innerHTML='<label>停留<input type="number" min="0" max="1440" inputmode="numeric">分钟</label>';
      item.stay=actions.querySelector('input');
      item.stay.value=stay;
      for(const [delta,label,image] of [[-1,'上移','arrow-up'],[1,'下移','arrow-down'],[0,'删除','x']]){
        const b=button('',()=>{
          const index=via.indexOf(item);
          via.splice(index,1);
          if(delta)via.splice(index+delta,0,item);
          if(!via.length)multi=false;
          render();
        },'symbol',image);
        b.dataset.action=label;
        actions.append(b);
      }
      node.append(actions);
    }
    return item;
  }
  const origin=row('origin',initial?.origin),destination=row('destination',initial?.destination,0,initial?.legModes?.at(-1));
  const swap=button('',()=>{
    origin.input.dataset.edited='true';
    [origin.input.value,destination.input.value]=[destination.input.value,origin.input.value];
    browse.swap();
  },'symbol swap','rotate-ccw');
  swap.setAttribute('aria-label','交换起终点');
  origin.node.append(swap);
  for(const [n,p] of (initial?.waypoints||[]).entries())via.push(row(waypointKey(n),p.name,p.stay,initial.legModes?.[n]));
  function updateMode(){
    const choices=new Set([...via,destination].map(item=>item.select.value));
    showMode(multi?(choices.size>1?'mixed':destination.select.value):form.elements.mode.value);
  }
  function render(){
    browse.reorderWaypoints(via.map(item=>item.key));
    const all=[origin,...via,destination];
    stops.replaceChildren(...all.map(item=>item.node));
    for(const [n,item] of all.entries()){
      const {node,input,select}=item;
      const label=item===origin?'出发地':item===destination?'目的地':'途经点 '+n;
      if(item.stay)item.key=waypointKey(n-1);
      input.name=item.key;
      input.placeholder='输入'+label;
      input.setAttribute('aria-label',label);
      node.dataset.kind=item.stay?'via':item.key;
      node.querySelector('.pick-stop').setAttribute('aria-label','地图选择'+label);
      node.querySelector('.pick-stop').title='地图选择'+label;
      if(select){
        select.parentElement.hidden=!multi;
        select.previousElementSibling.textContent='第 '+n+' 程';
        select.setAttribute('aria-label','第 '+n+' 程交通方式');
        select.parentElement.style.setProperty('--leg',legColors[n-1]);
      }
      if(item.stay){
        node.querySelector('.address-field span').textContent=n;
        item.stay.setAttribute('aria-label',label+' 停留分钟');
        for(const b of node.querySelectorAll('[data-action]')){
          b.setAttribute('aria-label',b.dataset.action+label);
          b.disabled=b.dataset.action==='上移' && n===1 || b.dataset.action==='下移' && n===via.length;
        }
      }
    }
    add.disabled=via.length>=maxWaypoints;
    toggle.setAttribute('aria-pressed',String(multi));
    form.classList.toggle('multi',multi);
    form.classList.toggle('with-stops',!!via.length);
    radios.hidden=multi;
    updateMode();
  }
  form.addWaypoint=place=>{
    if(via.length>=maxWaypoints)return notify('最多添加 '+maxWaypoints+' 个途经点。');
    const item=row('',place?.name);
    via.push(item);render();expand();
    if(place)browse.putPoint(item.key,place);
    else item.input.focus({preventScroll:true});
    item.node.scrollIntoView({block:'nearest'});
  };
  add.onclick=()=>form.addWaypoint();
  toggle.onclick=()=>{
    multi=!multi;
    if(multi && !via.length)form.addWaypoint();
    else render();
    if(multi)expand();
  };
  form.setTravelMode=value=>{
    radios.querySelector('input[value="'+value+'"]').checked=true;
    if(multi)for(const item of [...via,destination])item.select.value=value;
  };
  radios.onchange=e=>selectMode(e.target.value);
  form.getRouteFields=()=>{
    const fields={origin:origin.input.value.trim(),destination:destination.input.value.trim(),...browse.fields(),
      mode:form.elements.mode.value};
    if(initial?.journey)fields.journey={...initial.journey,optimizeOrder:false};
    if(via.length)fields.waypoints=via.map((item,n)=>{
      const name=item.input.value.trim(),original=initial?.waypoints?.[n];
      return {name,stay:Number(item.stay.value),...(original?.rest&&original.name===name?{rest:true}:{})};
    });
    if(multi){
      fields.legModes=[...via,destination].map(item=>item.select.value);
      fields.mode=fields.legModes[0];
    }
    return fields;
  };
  form.onsubmit=e=>{
    e.preventDefault();
    const fields=form.getRouteFields();
    const names=[fields.origin,...via.map(item=>item.input.value.trim()),fields.destination];
    if(names.some(s=>!s))return notify('请补全所有地点。');
    const description=names.slice(1).map((s,n)=>' → '+s+(fields.legModes?'（'+travelLabels[fields.legModes[n]]+'）':'')).join('');
    plan((fields.legModes?'多程':travelLabels[fields.mode])+' · '+names[0]+description,fields);
  };
  radios.querySelector('input[value="'+(mode||'car')+'"]').checked=true;
  render();
  return form;
}
