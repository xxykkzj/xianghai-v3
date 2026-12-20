import { randomUUID } from 'node:crypto';
import { beforeAll,afterAll,expect,inject,it } from 'vitest';
import { createRuntime } from '../runtime.js';
import { deliverOutbox } from '../outbox.js';
import { createWorkNotificationSimulator } from '../../../../packages/simulators/src/work-notification.js';
const provider=createWorkNotificationSimulator();let runtime:Awaited<ReturnType<typeof createRuntime>>;
const staff=[randomUUID(),randomUUID()],users=['synthetic-notify-one','synthetic-notify-two'];
beforeAll(async()=>{
 runtime=await createRuntime({connectionString:inject('databaseUrl'),origin:'http://127.0.0.1:5173',secureCookies:false,outboxQueue:`notification-${randomUUID()}`,notifications:{scopeId:'synthetic-notify',corpId:'synthetic-notify-corp',agentId:'synthetic-agent',provider}});
 for(let i=0;i<staff.length;i++){await runtime.db.insertInto('staff').values({id:staff[i]!,name:`合成通知前台${i}`,status:'ACTIVE',dingtalk_user_id:null}).execute();await runtime.db.insertInto('staff_role').values({staff_id:staff[i]!,role:'FRONT_DESK'}).execute();await runtime.db.insertInto('dingtalk_identity').values({id:randomUUID(),corp_id:'synthetic-notify-corp',user_id:users[i]!,staff_id:staff[i]!}).execute();}
 await runtime.db.insertInto('notification_settings').values({singleton:true,recipient_staff_ids:staff}).onConflict(oc=>oc.column('singleton').doUpdateSet({recipient_staff_ids:staff})).execute();
});
afterAll(async()=>{if(runtime){await runtime.db.deleteFrom('notification_settings').execute();await runtime.close();}});
async function event(topic='stay.rule.failed'){const id=randomUUID();await runtime.db.insertInto('outbox').values({id,topic,payload:{reservationReference:'SYNTH-NOTIFY-1',ruleName:'未到处理',text:'旧模板不可直接送出'},last_error:null,completed_at:null}).execute();return id;}
async function state(id:string){return runtime.db.selectFrom('outbox').selectAll().where('id','=',id).executeTakeFirstOrThrow();}
it('[NTF-01][NTF-02] provider acceptance stays pending until query confirms delivery including unread success',async()=>{
 const id=await event();await deliverOutbox(runtime,id);expect((await state(id)).state).toBe('PENDING');expect(provider.submissions()).toHaveLength(1);await deliverOutbox(runtime,id);expect((await state(id)).state).toBe('SENT');expect(provider.queries()).toHaveLength(1);
});

it('[NTF-02] retries only explicitly failed original recipients while freezing the successful recipient and template',async()=>{
 const id=await event();const before=provider.submissions().length;await deliverOutbox(runtime,id);
 provider.queueQuery({complete:true,recipients:[{userId:users[0]!,outcome:'SUCCEEDED',read:false,safeCode:null},{userId:users[1]!,outcome:'FAILED',read:null,safeCode:'SYNTHETIC_EXPLICIT_FAILURE'}]});await deliverOutbox(runtime,id);expect((await state(id)).state).toBe('FAILED');
 const original=provider.submissions().at(-1)!;
 await runtime.db.insertInto('notification_template').values({topic:'RULE_FAILURE',text:'配置后来改变',enabled:true}).onConflict(oc=>oc.column('topic').doUpdateSet({text:'配置后来改变',version:2})).execute();
 await runtime.db.updateTable('notification_settings').set({recipient_staff_ids:[staff[0]!]}).where('singleton','=',true).execute();
 const {retryNotification}=await import('../notification-write.js');await runtime.db.transaction().execute(async db=>retryNotification(runtime,db,id,(await state(id)).version));
 await deliverOutbox(runtime,id);expect(provider.submissions()).toHaveLength(before+2);expect(provider.submissions().at(-1)).toMatchObject({recipientUserIds:[users[1]],text:original.text});await deliverOutbox(runtime,id);expect((await state(id)).state).toBe('SENT');
 const recipients=await runtime.db.selectFrom('notification_recipient').selectAll().where('outbox_id','=',id).execute();expect(recipients.every(row=>row.outcome==='SUCCEEDED')).toBe(true);
 await runtime.db.deleteFrom('notification_template').where('topic','=','RULE_FAILURE').execute();await runtime.db.updateTable('notification_settings').set({recipient_staff_ids:staff}).where('singleton','=',true).execute();
});
it('[NTF-02][OPS-04] unknown sends cannot be retried or replayed and query transport failure never repeats send',async()=>{
 const {retryNotification}=await import('../notification-write.js');const id=await event(),before=provider.submissions().length;provider.queueSend('THROW');await deliverOutbox(runtime,id);expect((await state(id)).state).toBe('UNKNOWN');
 await Promise.all([deliverOutbox(runtime,id),deliverOutbox(runtime,id)]);expect(provider.submissions()).toHaveLength(before+1);
 await expect(runtime.db.transaction().execute(async db=>retryNotification(runtime,db,id,(await state(id)).version))).rejects.toMatchObject({code:'NOTIFICATION_RETRY_FORBIDDEN'});
 const other=await event();await deliverOutbox(runtime,other);provider.queueQuery('THROW');await deliverOutbox(runtime,other);expect((await state(other)).state).toBe('PENDING');await deliverOutbox(runtime,other);expect((await state(other)).state).toBe('SENT');expect(provider.submissions()).toHaveLength(before+2);
});
it('[NTF-01][NTF-03] no-topic and disabled-template are SKIPPED, while missing configured recipients is FAILED',async()=>{
 const before=provider.submissions().length,unrelated=await event('staff.access.changed');await deliverOutbox(runtime,unrelated);expect((await state(unrelated)).state).toBe('SKIPPED');
 await runtime.db.insertInto('notification_template').values({topic:'RULE_FAILURE',text:'合成关闭通知',enabled:false}).execute();const disabled=await event();await deliverOutbox(runtime,disabled);expect((await state(disabled)).state).toBe('SKIPPED');await runtime.db.deleteFrom('notification_template').where('topic','=','RULE_FAILURE').execute();
 await runtime.db.updateTable('notification_settings').set({recipient_staff_ids:[]}).where('singleton','=',true).execute();const empty=await event();await deliverOutbox(runtime,empty);expect(await state(empty)).toMatchObject({state:'FAILED',last_error:'NOTIFICATION_RECIPIENTS_REQUIRED'});expect(provider.submissions()).toHaveLength(before);await runtime.db.updateTable('notification_settings').set({recipient_staff_ids:staff}).where('singleton','=',true).execute();
});
it('[NTF-01][IAM-04] repeat jobs send once and failed subset is rechecked against current FRONT_DESK role',async()=>{
 const id=await event(),before=provider.submissions().length;await Promise.all(Array.from({length:8},()=>deliverOutbox(runtime,id)));expect(provider.submissions()).toHaveLength(before+1);expect((await state(id)).state).toBe('SENT');
 const another=await event();provider.queueSend({state:'REJECTED',safeCode:'SYNTHETIC_REJECTED',retryable:true});await deliverOutbox(runtime,another);const {retryNotification}=await import('../notification-write.js');await runtime.db.transaction().execute(async db=>retryNotification(runtime,db,another,(await state(another)).version));
 await runtime.db.deleteFrom('staff_role').where('staff_id','=',staff[1]!).execute();await runtime.db.insertInto('staff_role').values({staff_id:staff[1]!,role:'ADMIN'}).execute();await deliverOutbox(runtime,another);expect(provider.submissions().at(-1)?.recipientUserIds).toEqual([users[0]]);await deliverOutbox(runtime,another);expect((await state(another)).state).toBe('FAILED');
 await runtime.db.deleteFrom('staff_role').where('staff_id','=',staff[1]!).execute();await runtime.db.insertInto('staff_role').values({staff_id:staff[1]!,role:'FRONT_DESK'}).execute();
});
it('[NTF-02] crash after provider acceptance leaves durable SUBMITTING and recovers to UNKNOWN without a second send',async()=>{
 const {sql}=await import('kysely');const id=await event(),before=provider.submissions().length;
 await sql.raw(`create function synthetic_notification_attempt_failure() returns trigger language plpgsql as $$ begin if new.outbox_id='${id}'::uuid then raise exception 'SYNTHETIC_NOTIFICATION_LEDGER_FAILURE'; end if; return new; end $$;create trigger synthetic_notification_attempt_failure before insert on notification_attempt for each row execute function synthetic_notification_attempt_failure()`).execute(runtime.db);
 try{await expect(deliverOutbox(runtime,id)).rejects.toThrow();}finally{await sql.raw('drop trigger synthetic_notification_attempt_failure on notification_attempt;drop function synthetic_notification_attempt_failure()').execute(runtime.db);}
 expect((await runtime.db.selectFrom('notification_delivery').select('phase').where('outbox_id','=',id).executeTakeFirstOrThrow()).phase).toBe('SUBMITTING');await deliverOutbox(runtime,id);expect((await state(id)).state).toBe('UNKNOWN');expect(provider.submissions()).toHaveLength(before+1);
});
it('[NTF-01] definite retryable failure persists a future retry time and never hot-loops or exceeds five submissions',async()=>{
 const id=await event(),before=provider.submissions().length;provider.queueSend({state:'REJECTED',safeCode:'SYNTHETIC_RETRYABLE',retryable:true});await deliverOutbox(runtime,id);
 expect((await state(id)).next_attempt_at).not.toBeNull();expect((await state(id)).next_attempt_at!.getTime()).toBeGreaterThan(Date.now());await deliverOutbox(runtime,id);expect(provider.submissions()).toHaveLength(before+1);
 for(let i=1;i<5;i++){await runtime.db.updateTable('outbox').set({next_attempt_at:new Date(Date.now()-1000)}).where('id','=',id).execute();provider.queueSend({state:'REJECTED',safeCode:'SYNTHETIC_RETRYABLE',retryable:true});await deliverOutbox(runtime,id);}
 expect(provider.submissions()).toHaveLength(before+5);expect((await state(id)).state).toBe('FAILED');expect((await state(id)).next_attempt_at).toBeNull();await deliverOutbox(runtime,id);expect(provider.submissions()).toHaveLength(before+5);
});
it('[NTF-01][NTF-02] real pg-boss worker records acceptance then queries without a duplicate send',async()=>{
 const {startOutboxWorker}=await import('../outbox.js');const id=await event(),before=provider.submissions().length;await startOutboxWorker(runtime);await runtime.boss.send(runtime.outboxQueue,{eventId:id});
 await expect.poll(async()=>(await state(id)).state,{timeout:10_000}).toBe('SENT');
 expect(provider.submissions()).toHaveLength(before+1);const attempts=await runtime.db.selectFrom('notification_attempt').select(['phase','outcome']).where('outbox_id','=',id).orderBy('attempt_no').execute();expect(attempts).toEqual([{phase:'SUBMIT',outcome:'ACCEPTED'},{phase:'QUERY',outcome:'COMPLETE'}]);
});
it('[NTF-02][INV-G] advisory serialization cannot exhaust the same pool needed to persist an accepted send',async()=>{
 const id=await event();const original=provider.send.bind(provider);let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 provider.send=async input=>{entered();await gate;return original(input);};
 const first=deliverOutbox(runtime,id);await started;
 const followers=Array.from({length:runtime.pool.options.max??12},()=>deliverOutbox(runtime,id));
 try{
  await expect.poll(()=>runtime.pool.waitingCount,{timeout:5000}).toBeGreaterThan(0);release();
  const results=await Promise.allSettled([first,...followers]);expect(results.every(result=>result.status==='fulfilled')).toBe(true);expect((await state(id)).state).toBe('SENT');
 }finally{release();provider.send=original;await Promise.allSettled([first,...followers]);}
});

it('[APR-07][NTF-01][NTF-03] approval attention producer links its stable inbox and ignores arbitrary source text',async()=>{
 const {notifyApproval}=await import('../approval-common.js');const inboxId=randomUUID();
 await runtime.db.transaction().execute(db=>notifyApproval(db,runtime,inboxId,[{code:'APPROVAL_DATE_INVALID',severity:'BLOCKING',blocks:'CREATE',phase:'PARSE',rowId:null,originalRowNumber:null,field:'startDate',message:'请填写有效的住宿开始日期和最后住宿的一晚。'}]));
 const produced=await runtime.db.selectFrom('outbox').selectAll().where('topic','=','approval.attention').where('payload','@>',{approvalId:inboxId}).executeTakeFirstOrThrow();
 await deliverOutbox(runtime,produced.id);expect(provider.submissions().at(-1)?.text).toContain(`/approvals/${inboxId}`);expect(provider.submissions().at(-1)?.text).not.toContain('住宿审批需要核对，请前台打开审批收件箱处理。');expect((await state(produced.id)).state).toBe('PENDING');
});
