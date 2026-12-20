import { sql } from 'kysely';
import type { Runtime } from './runtime.js';
import { dispatchNotification } from './notification-dispatch.js';
export async function deliverOutbox(runtime:Runtime,eventId:string):Promise<void>{
 // The session lock and all persistence share one checked-out connection. Waiting
 // callers must not consume every connection needed by the accepted sender.
 await runtime.db.connection().execute(async db=>{
  await sql`select pg_advisory_lock(hashtextextended(${eventId},1))`.execute(db);
  try{await dispatchNotification({...runtime,db},eventId);}
  finally{await sql`select pg_advisory_unlock(hashtextextended(${eventId},1))`.execute(db);}
 });
}
export async function startOutboxWorker(runtime:Runtime):Promise<void>{
 await runtime.boss.work<{eventId:string},void>(runtime.outboxQueue,{transactional:false,pollingIntervalSeconds:0.5},async jobs=>{
  for(const job of jobs){await deliverOutbox(runtime,job.data.eventId);const event=await runtime.db.selectFrom('outbox').select(['state','next_attempt_at']).where('id','=',job.data.eventId).executeTakeFirst();
   // A new durable job queries accepted deliveries; this never re-sends an unknown submission.
   if(event&&['PENDING','FAILED'].includes(event.state)&&event.next_attempt_at!==null){if(!await runtime.boss.send(runtime.outboxQueue,{eventId:job.data.eventId},{startAfter:event.next_attempt_at}))throw new Error('NOTIFICATION_REQUEUE_FAILED');}
  }
 });
}
