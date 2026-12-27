export function exampleResponse(tool, params) {
  const places = [
    {id:'example-origin', name:'苏州站', location:'120.606,31.329', type:'交通设施服务;火车站', cityname:'苏州市'},
    {id:'example-a', name:'示例老街甲', location:'120.594,31.318', type:'风景名胜', cityname:'苏州市'},
    {id:'example-b', name:'示例老街乙', location:'120.624,31.312', type:'风景名胜', cityname:'苏州市'}
  ];
  if (tool === 'search') return {status:'1', pois:[places[0]]};
  if (tool === 'around') return {status:'1', pois:places.slice(1)};
  const outward = params.origin === places[0].location;
  const firstStreet = [params.origin,params.destination].includes(places[1].location);
  const minutes = firstStreet ? (outward ? 35 : 40) : 55;
  return {status:'1', route:{paths:[{cost:{duration:String(minutes * 60)},distance:String(minutes * 65)}]}};
}
// Test-only model transport. The production server never imports this file.
export async function modelReply(req,res,answer) {
  let raw='';
  for await(const piece of req) raw+=piece;
  const {messages}=JSON.parse(raw);
  const params=JSON.parse(messages[1].content);
  const output=answer(params);
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}));
}
export const testModel=provider=>({ROUTECARE_MODEL:'fixture',ROUTECARE_MODEL_URL:'http://127.0.0.1:'+provider.address().port+'/model',ROUTECARE_MODEL_KEY:''});
