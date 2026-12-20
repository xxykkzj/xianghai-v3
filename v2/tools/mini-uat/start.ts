import { spawn,spawnSync,type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { mkdir,rmdir } from 'node:fs/promises';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { bootstrapDevelopment } from '@hms/uat-data';
import { composeCommand } from '../dev/start.js';
import { assertMiniUatConfiguration } from './config.js';
import { miniUatCredentials,assertPortsAvailable } from './local.js';
import { MINI_UAT_PROJECT,inspectOwnedDocker } from './docker.js';
import { createMiniUatServer } from './server.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
function compose(action:readonly string[],password:string):void {
 const tool=composeCommand(),result=spawnSync(tool.command,[...tool.prefix,'--project-name',MINI_UAT_PROJECT,'--file',join(root,'tools/mini-uat/compose.yaml'),...action],{cwd:root,env:{...process.env,V2_MINI_UAT_DATABASE_PASSWORD:password},stdio:['ignore','pipe','pipe']});
 // Docker may echo its environment on failure. Only fixed diagnostic codes leave this process.
 if(result.error||result.status!==0)throw new Error('MINI_UAT_COMPOSE_FAILED');
}
async function stopChild(child:ChildProcess|undefined){if(!child||child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');await Promise.race([new Promise<void>(resolve=>child.once('exit',()=>resolve())),delay(5000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()));}}
async function databasePortReady():Promise<void>{
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){const reachable=await new Promise<boolean>(resolve=>{const socket=createConnection({host:'127.0.0.1',port:55435});const finish=(ok:boolean)=>{socket.destroy();resolve(ok);};socket.setTimeout(1000,()=>finish(false));socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));});if(reachable)return;await delay(200);}
 throw new Error('MINI_UAT_DATABASE_PORT_NOT_READY');
}
async function ready(child:ChildProcess):Promise<void>{
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){if(child.exitCode!==null||child.signalCode!==null)throw new Error('MINI_UAT_WEB_FAILED');try{const response=await fetch('http://127.0.0.1:5175/api/health/ready',{signal:AbortSignal.timeout(1000),redirect:'error'});if(response.ok&&await response.text().then(text=>text.includes('"ok"')))return;}catch{/* Retry only the dedicated localhost endpoint. */}await delay(200);}
 throw new Error('MINI_UAT_WEB_NOT_READY');
}
export async function runMiniUat(args:readonly string[]=process.argv.slice(2)):Promise<void>{
 const action=args[0]??'up',host=args.find(arg=>arg.startsWith('--host='))?.slice(7)??'127.0.0.1';
 if(!['up','stop','status','validate'].includes(action)||args.slice(1).some(arg=>!arg.startsWith('--host='))||args.filter(arg=>arg.startsWith('--host=')).length>1)throw new Error('MINI_UAT_ARGUMENTS_INVALID');
 if(process.env['NODE_ENV']==='production')throw new Error('MINI_UAT_MODE_REQUIRED');
 // No credentials are generated beside an unknown pre-existing Docker volume.
 const ownership=inspectOwnedDocker(),credentials=await miniUatCredentials(root,!ownership.hasData);
 assertMiniUatConfiguration({mode:'synthetic-mini-uat',host,uatKey:credentials.uatKey,markerToken:credentials.marker,developmentKey:credentials.developmentKey});
 if(action==='status'){process.stdout.write(ownership.running?'独立 Mini UAT 数据库正在运行；API/Web 由启动终端管理。\n':'独立 Mini UAT 数据库已停止；数据卷保留。\n');return;}
 if(action==='validate'){compose(['config','--quiet'],credentials.databasePassword);process.stdout.write('独立 Mini UAT 配置校验通过。\n');return;}
 // Check before Compose changes. Never close or replace a listener owned by someone else.
 await assertPortsAvailable('127.0.0.1',[4325,5175]);if(host!=='127.0.0.1')await assertPortsAvailable(host,[4325]);
 const lock=join(root,'.runtime/mini-uat/running.lock');await mkdir(lock,{mode:0o700}).catch(()=>{throw new Error('MINI_UAT_ALREADY_RUNNING');});
 let application:Awaited<ReturnType<typeof createMiniUatServer>>|undefined,web:ChildProcess|undefined,startedDatabase=false;
 let requestStop:()=>void=()=>undefined;const signal=new Promise<void>(resolve=>{requestStop=resolve;});process.once('SIGINT',requestStop);process.once('SIGTERM',requestStop);
 try{
  if(action==='stop'){if(ownership.running)compose(['stop','postgres'],credentials.databasePassword);process.stdout.write('仅独立 Mini UAT 数据库已停止，数据卷与凭据保留。\n');return;}
  if(!ownership.running)await assertPortsAvailable('127.0.0.1',[55435]);
  compose(['up','--detach','--wait','--wait-timeout','90','postgres'],credentials.databasePassword);startedDatabase=true;
  await databasePortReady();
  const connectionString=`postgresql://hms_mini_uat:${credentials.databasePassword}@127.0.0.1:55435/hms_uat_mini_local`;
  await bootstrapDevelopment({connectionString,markerToken:credentials.marker});
  application=await createMiniUatServer({connectionString,databasePurpose:'UAT',markerToken:credentials.marker,mode:'synthetic-mini-uat',host,port:4325,uatKey:credentials.uatKey,developmentKey:credentials.developmentKey,wechatHmacKey:credentials.wechatHmacKey,personalData:{activeKeyVersion:'mini-uat-v1',encryptionKeys:{'mini-uat-v1':Buffer.from(credentials.identityEncryptionKey,'hex')},hmacKey:Buffer.from(credentials.identityHmacKey,'hex'),draftEncryptionKeys:{'mini-uat-v1':Buffer.from(credentials.draftEncryptionKey,'hex')}},logSink:()=>undefined});
  web=spawn(process.execPath,[join(root,'apps/web/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','5175','--strictPort'],{cwd:join(root,'apps/web'),env:{...process.env,V2_DEV_API_URL:'http://127.0.0.1:4325'},stdio:'ignore'});web.on('error',requestStop);web.once('exit',requestStop);
  await ready(web);process.stdout.write(`合成本机管理入口：http://127.0.0.1:5175\n合成 Mini UAT API：${application.baseUrl}\n凭据仅保存在 .runtime/mini-uat/credentials.json；不会打印。按 Ctrl-C 停止此独立环境并保留数据。\n`);await signal;
 }finally{
  process.removeListener('SIGINT',requestStop);process.removeListener('SIGTERM',requestStop);
  try{await stopChild(web);}finally{try{await application?.close();}finally{try{if(startedDatabase){inspectOwnedDocker();compose(['stop','postgres'],credentials.databasePassword);}}finally{await rmdir(lock);}}}
 }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)runMiniUat().catch((error:unknown)=>{const code=error instanceof Error&&/^MINI_UAT_[A-Z_]+$/.test(error.message)?error.message:'MINI_UAT_START_FAILED';process.stderr.write(`${code}：独立合成 UAT 未完成；已有服务、数据和凭据保留，请核对本机配置。\n`);process.exitCode=1;});
