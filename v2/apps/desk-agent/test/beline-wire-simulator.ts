export function rawBelineSimulator(replies:readonly {body:unknown;status?:number}[]){
 const calls:{url:string;fields:Record<string,string>;signal:AbortSignal|null|undefined}[]=[];let index=0;
 const fetcher:typeof fetch=async(input,init)=>{calls.push({url:String(input),fields:Object.fromEntries(new URLSearchParams(String(init?.body??''))),signal:init?.signal});const reply=replies[index++];if(!reply)throw new Error('SYNTHETIC_SCRIPT_EXHAUSTED');return new Response(JSON.stringify(reply.body),{status:reply.status??200,headers:{'content-type':'application/json;charset=UTF-8'}});};
 return {calls,fetcher};
}
