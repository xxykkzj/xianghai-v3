import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import type { FastifyRequest } from 'fastify';
import type { Database, JsonValue } from '@hms/db';
import { capabilitiesForRoles, createApiError } from '@hms/contracts';
import { authenticate } from './authentication.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { idempotent, type Outcome } from './mutations.js';
import type { Runtime } from './runtime.js';
export type WechatDb=Runtime['db']|Transaction<Database>;
export async function wechatClock(db:WechatDb){const value=await sql<{now:Date}>`select clock_timestamp() as now`.execute(db);return value.rows[0]!.now;}
export function operationKey(request:FastifyRequest){const key=request.headers['idempotency-key'];if(typeof key!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(key))throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');return key;}
export function requireWechat(runtime:Runtime){if(!runtime.wechat)throw new ApiFailure(503,'WECHAT_UNAVAILABLE');return runtime.wechat;}
export async function wechatEvent(runtime:Runtime,db:Transaction<Database>,request:FastifyRequest,actorId:string|null,action:string,entityType:string,entityId:string,details:JsonValue,notify=true){
 await db.insertInto('audit_event').values({actor_id:actorId,action,entity_type:entityType,entity_id:entityId,before_after:details,request_id:request.id}).execute();
 if(notify){const id=randomUUID();await db.insertInto('outbox').values({id,topic:action,payload:{entityType,entityId,text:'员工小程序绑定资料已变更，请核对。'},last_error:null,completed_at:null}).execute();
 if(!await runtime.boss.send(runtime.outboxQueue,{eventId:id},{db:fromKysely(db)}))throw new Error('OUTBOX_ENQUEUE_FAILED');}
}
export async function wechatWrite(runtime:Runtime,request:FastifyRequest,operation:string,input:unknown,targetStaff:string[],perform:(db:Transaction<Database>,actorId:string)=>Promise<Outcome>):Promise<Outcome>{
 const initial=request.actor;if(!initial)throw new ApiFailure(401,'AUTH_REQUIRED');const key=operationKey(request);
 return runtime.db.transaction().execute(async db=>{
  await db.selectFrom('staff').select('id').where('id','in',[...new Set([initial.id,...targetStaff])].sort()).orderBy('id').forUpdate().execute();
  const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('wechat.bindings.manage'))throw new ApiFailure(403,'FORBIDDEN');
  const prior=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actor.id).where('key','=',key).where('operation','like','wechat.%').executeTakeFirst();
  if(prior&&prior.operation!==operation)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  return idempotent(db,actor.id,operation,key,input,async()=>{
   await sql`savepoint wechat_write`.execute(db);
   try{const result=await perform(db,actor.id);await sql`set constraints all immediate`.execute(db);await sql`release savepoint wechat_write`.execute(db);return result;}
   catch(error){const failure=error instanceof ApiFailure?error:typeof error==='object'&&error!==null&&'code'in error&&['23505','23514'].includes(String(error.code))?new ApiFailure(409,'WECHAT_BINDING_CONFLICT'):undefined;
    if(!failure)throw error;await sql`rollback to savepoint wechat_write`.execute(db);await sql`release savepoint wechat_write`.execute(db);return{status:failure.status,body:asJson(createApiError(failure.code,request.id,failure.details))};}
  });
 });
}
