export const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const icon=name=>'<i aria-hidden="true" data-i="'+name+'" style="--icon:url(/icons/'+name+'.svg)"></i>';
export const symbol=(name,title,cls='')=>'<button type="button" class="symbol '+cls+'" title="'+title+'" aria-label="'+title+'">'+icon(name)+'</button>';
export function button(label,fn,cls='',image){
  const el=document.createElement('button');
  el.type='button';
  if(image) el.innerHTML=icon(image);
  el.append(label);
  el.className=cls;
  el.onclick=fn;
  return el;
}
