/** Official URL shape: https://open.dingtalk.com/document/isvapp-server/data-format.
 * Only explicit provider fields enter this function; raw.url is never interpreted. */
export function safeApprovalLink(value:unknown,context:{instanceId:string;corpId?:string|null|undefined}):string|null{
 if(typeof value!=='string'||value.length>2000||!value.startsWith('https://aflow.dingtalk.com/dingtalk/mobile/homepage.htm?'))return null;
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.hostname!=='aflow.dingtalk.com'||url.username||url.password||url.port||url.pathname!=='/dingtalk/mobile/homepage.htm'||!['','#approval'].includes(url.hash))return null;
  const values:Readonly<Record<string,readonly string[]>>={dd_share:['false',''],showmenu:['true','false'],dd_progress:['false'],back:['native'],taskId:[''],dinghash:['approval'],dd_from:['isv']};
  const seen=new Set<string>();for(const [key,content] of url.searchParams){if(seen.has(key))return null;seen.add(key);if(key==='procInstId'){if(content!==context.instanceId)return null;}else if(key==='corpid'){if(!context.corpId||content!==context.corpId)return null;}else if(!values[key]?.includes(content))return null;}
  if(!seen.has('procInstId'))return null;return url.toString();
 }catch{return null;}
}
