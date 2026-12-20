import { spawnSync } from 'node:child_process';
export const MINI_UAT_PROJECT='hms-v2-mini-uat',MINI_UAT_VOLUME='hms-v2-mini-uat_postgres-data';
interface Resource { labels:Record<string,string>; service?:string }
export function assertOwnedResources(resources:readonly Resource[]):void {
 for(const resource of resources){if(resource.labels['com.docker.compose.project']!==MINI_UAT_PROJECT||resource.labels['hms.synthetic-purpose']!=='mini-uat-v1'||(resource.service!==undefined&&resource.service!=='postgres'))throw new Error('MINI_UAT_FOREIGN_DOCKER_RESOURCE');}
}
function docker(args:string[],optional=false):string|null {
 const result=spawnSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 if(result.error||result.status!==0){if(optional)return null;throw new Error('MINI_UAT_DOCKER_UNAVAILABLE');}return result.stdout.trim();
}
export function inspectOwnedDocker():{hasData:boolean;running:boolean} {
 docker(['info','--format','{{.ServerVersion}}']);
 const network=docker(['network','inspect','--format','{{json .Labels}}',`${MINI_UAT_PROJECT}_synthetic`],true);
 if(network!==null){const labels=JSON.parse(network) as Record<string,string>;if(labels['com.docker.compose.project']!==MINI_UAT_PROJECT||labels['com.docker.compose.network']!=='synthetic')throw new Error('MINI_UAT_FOREIGN_DOCKER_RESOURCE');}
 const containerIds=docker(['ps','--all','--quiet','--filter',`label=com.docker.compose.project=${MINI_UAT_PROJECT}`])!.split('\n').filter(Boolean);
 if(containerIds.length>1)throw new Error('MINI_UAT_FOREIGN_DOCKER_RESOURCE');
 let running=false;
 for(const id of containerIds){
  const raw=docker(['inspect','--format','{{json .Config.Labels}}\n{{json .State.Running}}\n{{json .Mounts}}\n{{json .HostConfig.PortBindings}}',id])!.split('\n');
  const labels=JSON.parse(raw[0]!) as Record<string,string>;assertOwnedResources([{labels,service:labels['com.docker.compose.service']??''}]);
  const mounts=JSON.parse(raw[2]!) as {Type:string;Name?:string;Destination:string}[],ports=JSON.parse(raw[3]!) as Record<string,{HostIp:string;HostPort:string}[]>;
  if(mounts.length!==1||mounts[0]?.Type!=='volume'||mounts[0].Name!==MINI_UAT_VOLUME||mounts[0].Destination!=='/var/lib/postgresql/data'||Object.keys(ports).length!==1||ports['5432/tcp']?.length!==1||ports['5432/tcp'][0]?.HostIp!=='127.0.0.1'||ports['5432/tcp'][0]?.HostPort!=='55435')throw new Error('MINI_UAT_FOREIGN_DOCKER_RESOURCE');
  running=raw[1]==='true';
 }
 const volume=docker(['volume','inspect','--format','{{json .Labels}}',MINI_UAT_VOLUME],true);
 if(volume!==null)assertOwnedResources([{labels:JSON.parse(volume) as Record<string,string>}]);
 return{hasData:volume!==null||containerIds.length>0||network!==null,running};
}
