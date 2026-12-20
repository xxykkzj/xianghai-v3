import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import { z } from 'zod';
import { capabilitiesForRoles, createApiError, IdSchema, PeopleOperationReceiptSchema, type Capability } from '@hms/contracts';
import type { Database, JsonValue } from '@hms/db';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { authenticate } from './authentication.js';
import { idempotent, type Outcome } from './mutations.js';
import { asJson } from './inventory-common.js';
import { requirePersonalData } from './reservation-common.js';
import { requestHash } from './security.js';
export const encryptedPersonalSchema=z.strictObject({algorithm:z.literal('AES-256-GCM'),keyVersion:z.string(),nonce:z.string(),ciphertext:z.string(),tag:z.string()});
export type PeopleTransaction=Transaction<Database>;
export async function authorizePeople(db:PeopleTransaction,request:FastifyRequest,capability:Capability,write=false){
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');
 if(request.method!=='GET'&&!IdSchema.safeParse(request.headers['idempotency-key']).success)throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');
 const lock=db.selectFrom('staff').select('id').where('id','=',request.actor.id);await(write?lock.forUpdate():lock.forShare()).execute();
 const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes(capability))throw new ApiFailure(403,'FORBIDDEN');return actor;
}
export function peopleCapability(operation:string):Capability{
 if(operation==='people.export')return 'people.export';
 if(operation==='people.settings.updated'||operation==='people.identities.rotated')return 'people.settings.manage';
 return 'people.manage';
}
export async function peopleAudit(runtime:Runtime,db:PeopleTransaction,request:FastifyRequest,actor:string,action:string,id:string,details:JsonValue){
 const eventId=randomUUID();let safeDetails=details;
 if(details!==null&&typeof details==='object'&&!Array.isArray(details)&&typeof details['reason']==='string'){
  const {reason,...metadata}=details;safeDetails={...metadata,reasonProtected:asJson(requirePersonalData(runtime).auditReasons.encrypt({reason},{eventId,actorId:actor}))};
 }
 await db.insertInto('audit_event').values({id:eventId,actor_id:actor,action,entity_type:action.startsWith('people.export')?'personal_export':'person',entity_id:id,before_after:safeDetails,request_id:request.id}).execute();
}
export async function peopleWrite(runtime:Runtime,request:FastifyRequest,operation:string,input:unknown,perform:(db:PeopleTransaction,actor:string,key:string)=>Promise<Outcome&{id:string;audit:JsonValue;notify?:boolean}>){
 const parsedKey=IdSchema.safeParse(request.headers['idempotency-key']);if(!parsedKey.success)throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');const key=parsedKey.data;
 const services=requirePersonalData(runtime);
 return runtime.db.transaction().execute(async db=>{
  const actor=await authorizePeople(db,request,peopleCapability(operation),true);
  const previous=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actor.id).where('key','=',key).where('operation','like','people.%').executeTakeFirst();
  if(previous&&previous.operation!==operation)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  return idempotent(db,actor.id,operation,key,{digest:services.fingerprintRequest(requestHash(input))},async()=>{
   await sql`savepoint people_write`.execute(db);
   try{
    const result=await perform(db,actor.id,key);
    await peopleAudit(runtime,db,request,actor.id,operation.split(':')[0]!,result.id,result.audit);
    if(result.notify){
     const id=randomUUID();await db.insertInto('outbox').values({id,topic:operation.split(':')[0]!,payload:{entityType:'person',entityId:result.id,text:'客档资料已更新，请刷新核对。'},last_error:null,completed_at:null}).execute();
     if(!await runtime.boss.send(runtime.outboxQueue,{eventId:id},{db:fromKysely(db)}))throw new Error('OUTBOX_ENQUEUE_FAILED');
    }
    await sql`set constraints all immediate`.execute(db);await sql`release savepoint people_write`.execute(db);
    return {status:result.status,body:result.body};
   }catch(error){
    let failure=error instanceof ApiFailure?error:undefined;
    if(!failure&&typeof error==='object'&&error!==null&&'code' in error&&error.code==='23505')failure=new ApiFailure(409,operation==='people.export'?'IDEMPOTENCY_CONFLICT':'IDENTITY_CONFLICT');
    if(!failure)throw error;
    if(failure.status>=500)throw failure;
    await sql`rollback to savepoint people_write`.execute(db);await sql`release savepoint people_write`.execute(db);
    return {status:failure.status,body:asJson(createApiError(failure.code,request.id,failure.details))};
   }
  });
 });
}
export async function peopleReceipt(runtime:Runtime,request:FastifyRequest,key:string){
 return runtime.db.transaction().execute(async db=>{
  const actor=await authorizePeople(db,request,'people.read');
  const row=await db.selectFrom('idempotency').select(['operation','response','status_code']).where('actor_id','=',actor.id).where('key','=',key).where('operation','like','people.%').executeTakeFirst();
  if(row&&!capabilitiesForRoles(actor.roles).includes(peopleCapability(row.operation)))throw new ApiFailure(403,'FORBIDDEN');
  return PeopleOperationReceiptSchema.parse(row?{state:'COMPLETED',status:row.status_code,body:row.response}:{state:'NOT_FOUND'});
 });
}
