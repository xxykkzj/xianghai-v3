import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';
/** Test-only observation: fixed query labels, numeric timing, pool counts and PostgreSQL wait categories. */
export async function startDiagnostics(server: Server, observer: Pool, applicationPool: Pool) {
 const connection=await observer.connect();
 let previousTimeout:string;
 try{previousTimeout=(await connection.query<{statement_timeout:string}>('SHOW statement_timeout')).rows[0]!.statement_timeout;await connection.query("SELECT set_config('statement_timeout','1000',false)");}
 catch(error:unknown){connection.release();throw error;}
 const started=performance.now(),cpu=process.cpuUsage(),lag=monitorEventLoopDelay({resolution:10});lag.enable();
 const requests:{ordinal:number;enteredMs:number;finishedMs?:number;status?:number}[]=[];
 const samples:{atMs:number;queryMs:number;pool:{total:number;idle:number;waiting:number};active:Activity[]}[]=[];
 let active=true,observationFailed=false,truncated=false;
 const onRequest=(request:IncomingMessage,response:ServerResponse)=>{
  if(request.method!=='POST'||!/^\/api\/reservations\/[a-f0-9-]{36}\/allocation\/commit$/.test(request.url??''))return;
  const row:{ordinal:number;enteredMs:number;finishedMs?:number;status?:number}={ordinal:requests.length+1,enteredMs:performance.now()-started};requests.push(row);
  response.once('finish',()=>{row.finishedMs=performance.now()-started;row.status=response.statusCode;});
 };
 server.prependListener('request',onRequest);
 const observing=(async()=>{
  while(active){
   const atMs=performance.now()-started;
   try{
    const result=await connection.query<Activity>({text:`SELECT pid,state,wait_event_type AS "waitType",wait_event AS "waitEvent",pg_blocking_pids(pid) AS blockers,
     CASE WHEN query ~* '^commit' THEN 'COMMIT' WHEN query ~* '^set constraints' THEN 'CONSTRAINTS'
      WHEN query LIKE '%m0_jobs%' THEN 'QUEUE' WHEN query LIKE '%"blacklist_%' THEN 'BLACKLIST'
      WHEN query LIKE '%"person%' THEN 'PERSON' WHEN query LIKE '%"reservation_member"%' THEN 'MEMBERS'
      WHEN query LIKE '%"reservation"%' THEN 'RESERVATION' WHEN query LIKE '%"room_stay%' THEN 'STAY'
      WHEN query LIKE '%"bed_hold"%' THEN 'HOLD' WHEN query LIKE '%"room"%' THEN 'ROOM'
      WHEN query LIKE '%"building"%' OR query LIKE '%"floor"%' OR query LIKE '%"room_type"%' THEN 'CATALOG'
      WHEN query LIKE '%"audit_event"%' THEN 'AUDIT' WHEN query LIKE '%"idempotency"%' THEN 'RECEIPT'
      WHEN query LIKE '%"staff"%' THEN 'STAFF' WHEN query LIKE '%"outbox"%' THEN 'OUTBOX' ELSE 'OTHER' END AS stage
     FROM pg_stat_activity WHERE datname=current_database() AND application_name='hms-v2' AND pid<>pg_backend_pid() AND state<>'idle' ORDER BY pid`});
    if(samples.length<1500)samples.push({atMs,queryMs:performance.now()-started-atMs,pool:{total:applicationPool.totalCount,idle:applicationPool.idleCount,waiting:applicationPool.waitingCount},active:result.rows});else{truncated=true;break;}
   }catch{observationFailed=true;break;}
   if(active)await delay(20);
  }
 })();
 return {stop:async()=>{
  active=false;await observing;server.removeListener('request',onRequest);lag.disable();const usage=process.cpuUsage(cpu);
  try{await connection.query("SELECT set_config('statement_timeout',$1,false)",[previousTimeout]);}finally{connection.release();}
  return {observationalOnly:true,elapsedMs:performance.now()-started,requests,samples,observationFailed,truncated,eventLoop:{maxMs:lag.max/1e6,meanMs:Number.isFinite(lag.mean)?lag.mean/1e6:null},processCpuMs:{user:usage.user/1000,system:usage.system/1000}};
 }};
}
interface Activity {pid:number;state:string;waitType:string|null;waitEvent:string|null;blockers:number[];stage:string}
