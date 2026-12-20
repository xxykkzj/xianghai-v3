/** Official instance link template: https://open.dingtalk.com/document/isvapp-server/data-format. */
const endpoint='https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm';
interface Context {corpId:string;instanceId:string}
/** A source URL is evidence to validate, never an arbitrary redirect to forward. */
export function officialApprovalLink(context:Context,source?:unknown):string|null{
 if(source!==undefined){
  if(typeof source!=='string'||source.length>2000)return null;
  try{
   const url=new URL(source);
   if(url.origin!=='https://aflow.dingtalk.com'||url.pathname!=='/dingtalk/mobile/homepage.htm'||url.username||url.password||!['','#approval'].includes(url.hash))return null;
   const keys=[...url.searchParams.keys()];if(new Set(keys).size!==keys.length)return null;
   if(url.searchParams.get('procInstId')!==context.instanceId||url.searchParams.has('corpid')&&url.searchParams.get('corpid')!==context.corpId)return null;
  }catch{return null;}
 }
 const url=new URL(endpoint);url.searchParams.set('corpid',context.corpId);url.searchParams.set('procInstId',context.instanceId);url.hash='approval';return url.href;
}
