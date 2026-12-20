/** JSON.parse alone silently overwrites duplicate keys. Inspect the validated wire text before accepting it. */
export function parseProviderJson(text:string):unknown{
 const value:unknown=JSON.parse(text);
 const stack:({kind:'object';keys:Set<string>;key:boolean}|{kind:'array'})[]=[];
 for(let i=0;i<text.length;i++){
  const char=text[i];
  if(char==='"'){
   const start=i;i++;
   for(;i<text.length;i++){if(text[i]==='\\'){i++;continue;}if(text[i]==='"')break;}
   const parent=stack.at(-1);
   if(parent?.kind==='object'&&parent.key){const key=JSON.parse(text.slice(start,i+1)) as string;if(parent.keys.has(key))throw new Error('PROVIDER_RESPONSE_INVALID');parent.keys.add(key);parent.key=false;}
  }else if(char==='{')stack.push({kind:'object',keys:new Set(),key:true});
  else if(char==='[')stack.push({kind:'array'});
  else if(char==='}'||char===']')stack.pop();
  else if(char===','){const parent=stack.at(-1);if(parent?.kind==='object')parent.key=true;}
 }
 return value;
}
