export const toWorld=location=>{
  const [lng,lat]=location.split(',').map(Number);
  return [(lng+180)/360,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2];
};
export function toLocation([x,y]) {
  return [(x*360-180).toFixed(6),(Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI).toFixed(6)].join(',');
}

// Use CSS pixel insets in top, right, bottom, left order, including floating panels.
// A shifted camera keeps the entire route inside the unobscured map rectangle.
export function framing(coords,width,height,padding=[64,54,56,54],fractional=false){
  const [top,right,bottom,left]=padding;
  let west=Infinity,east=-Infinity,north=Infinity,south=-Infinity;
  for(const point of coords) {
    const [x,y]=toWorld(point);
    west=Math.min(west,x);east=Math.max(east,x);
    north=Math.min(north,y);south=Math.max(south,y);
  }
  const availableWidth=Math.max(32,width-left-right),availableHeight=Math.max(32,height-top-bottom);
  const scale=Math.min(availableWidth/(east-west),availableHeight/(south-north));
  const precision=fractional?10:1;
  const zoom=Math.max(3,Math.min(16,Math.floor(precision*Math.log2(scale/256))/precision));
  const pixels=256*2**zoom;
  return {zoom,center:[(east+west+(right-left)/pixels)/2,(north+south+(bottom-top)/pixels)/2]};
}
