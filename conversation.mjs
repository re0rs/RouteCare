import {applyFields,emptyIntent} from './intent.mjs';
import {coord} from './directions.mjs';
import {waypointKey} from './web/itinerary.js';

const workflows=new Set(['route','multi','meeting','ev','nearby','charge']);
const isSearch=workflow=>workflow==='nearby'||workflow==='charge';

// Capture the submitting tab's map snapshot separately from explicit form choices.
export function mapSnapshot(input){
  const snapshot={};
  for(const key of ['device','selected','map']){
    const place=input?.[key];
    if(!place || !coord(place.location))continue;
    const name=key==='device'?(place.cached?'上次定位':'我的位置'):key==='map'?'地图中心':place.name;
    snapshot[key]=applyFields(emptyIntent(),{point:{...place,name,key:'origin'}}).locations.origin;
  }
  return snapshot;
}

function sources(job){
  const refs=new Map();
  for(const [name,place] of Object.entries(job.mapContext||{}))refs.set('@'+name,place);
  job.context?.places?.forEach((p,n)=>refs.set('@result'+(n+1),p));
  return refs;
}

export function modelContext(job){
  const {places,...previous}=job.context||{};
  const references=Object.fromEntries([...sources(job)].map(([key,{name,city,address}])=>[key,{name,city,address}]));
  const {locations,...current}=job.intent;
  const {point,points,...manual}=job.manual||{};
  return {current,manual:job.manual?manual:undefined,previous:job.context?previous:undefined,references};
}

function searchSpec(value){
  const keywords=Array.isArray(value?.keywords)?[...new Set(value.keywords.map(s=>typeof s==='string'?s.trim().slice(0,60):'').filter(Boolean))]:[];
  if(!keywords.length || keywords.length>4 || !Number.isInteger(value.radius) || value.radius<100 || value.radius>50000)
    throw Error('周边检索条件无效');
  return {keywords,radius:value.radius};
}

// Resolve opaque handles only against device, map and Gaode observations held by this task.
function resolveReferences(job,fields){
  const refs=sources(job);
  const points=[];
  function read(name,key){
    if(typeof name!=='string'||!name.startsWith('@'))return name;
    const p=refs.get(name);
    if(!p){
      if(name==='@device')return '';
      throw {status:'question',message:'找不到引用的地点，请重新选点或告诉我地点名称。'};
    }
    points.push({...p,key});
    return p.name;
  }
  const patch={...fields};
  for(const key of ['origin','destination','via','activity'])if(key in patch)patch[key]=read(patch[key],key);
  if(Array.isArray(patch.people))patch.people=patch.people.map((p,n)=>({...p,origin:read(p.origin,'person'+n)}));
  if(Array.isArray(patch.waypoints))patch.waypoints=patch.waypoints.map((p,n)=>({...p,name:read(p.name,waypointKey(n))}));
  return {...patch,points};
}

function withManual(next,manual,fields){
  if(!manual?.meetingNote || !manual.people || !fields.people)return applyFields(next,manual);
  const people=manual.people.map((member,index)=>{
    const proposed=next.people[index];
    if(!proposed || proposed.name!==member.name || proposed.origin!==member.origin)return member;
    return {...proposed,...member};
  });
  return applyFields(next,{...manual,people});
}

export function interpretTurn(job,prior,result){
  // Some providers append a display label to a valid enum. Only the leading
  // token is a workflow identifier. Never infer a workflow from a place name.
  const workflow=typeof result.workflow==='string'?result.workflow.trim().split(/\s+/,1)[0]:result.workflow??prior.workflow;
  if(workflow!==undefined && !workflows.has(workflow))throw Error('未知任务');
  const {point,points,locations,nearby,...fields}=result.fields||{};
  const search=isSearch(workflow);
  const transition=workflow && (search!==!!prior.nearby || (workflow==='meeting')!==!!prior.meeting);
  const base=transition||result.newTrip===true?emptyIntent():structuredClone(prior);
  if(search){
    const spec=nearby??base.nearby;
    if(spec)base.nearby=searchSpec(spec);
    else if(result.action==='plan')throw Error('缺少搜索条件');
    base.workflow=workflow;
    const target={origin:fields.origin??base.origin,city:fields.city??base.city};
    if(!target.origin && job.mapContext?.device)target.origin='@device';
    const next=applyFields(base,resolveReferences(job,target));
    const start=job.manual?.points?.find(p=>p.key==='origin');
    return start?applyFields(next,{point:start}):next;
  }
  if(workflow){
    base.workflow=workflow;
    if(workflow==='route'||workflow==='multi'){
      for(const key of ['goal','transit','maxWalkMinutes','maxWalkMeters','maxTransfers','extraMinutes',
        'majorRoads','weather','cold','safety','avoidWalkTypes','allowedModes','requireSafety','requireAvoid','privateCar','returnCar','optimizeOrder']){
        if(!Object.hasOwn(fields,key))continue;
        fields.journey={[key]:fields[key],...fields.journey};
        delete fields[key];
      }
    }
    if(workflow==='meeting')fields.meeting=true;
    if(workflow==='ev')fields.ev=true;
    if(workflow==='route'||workflow==='multi')base.ev=false;
    if(workflow==='route' && prior.legModes && !fields.legModes)fields.legModes=[];
    if(workflow==='ev' && prior.legModes){
      fields.legModes=[];fields.waypoints=[];
    }
    if(workflow!=='meeting' && !fields.origin && !base.origin && job.mapContext?.device)fields.origin='@device';
    if((workflow==='route'||workflow==='multi') && !fields.mode && !base.mode && !fields.legModes)fields.mode='auto';
  }
  if(!fields.discovery && fields.destination?.discovery?.target==='destination'){
    fields.discovery=fields.destination.discovery;
  }
  const next=withManual(applyFields(base,resolveReferences(job,fields)),job.manual,fields);
  if(next.legModes?.length && !next.meeting && !next.ev)next.workflow='multi';
  return next;
}
