import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { capabilitiesForRoles,createApiError,IdSchema,BlacklistOperationReceiptSchema } from '@hms/contracts';
import { redactSensitive } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { authenticate } from './authentication.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { idempotent } from './mutations.js';
import { requestHash } from './security.js';
import { requirePersonalData,type ReservationChange,type ReservationTransaction } from './reservation-common.js';
export async function blacklistWrite(runtime:Runtime,request:FastifyRequest,operation:string,input:unknown,perform:(db:ReservationTransaction,actor:string)=>Promise<ReservationChange>){
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id,key=IdSchema.safeParse(request.headers['idempotency-key']);if(!key.success)throw new ApiFailure(400,'IDEMPOTENCY_REQUIRED');
 const protectedInput={digest:requirePersonalData(runtime).fingerprintRequest(requestHash(input))};
 return runtime.db.transaction().execute(async db=>{
  await db.selectFrom('staff').select('id').where('id','=',actorId).forUpdate().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('blacklist.manage'))throw new ApiFailure(403,'FORBIDDEN');
  const previous=await db.selectFrom('idempotency').select('operation').where('actor_id','=',actorId).where('key','=',key.data).where('operation','like','blacklist.%').executeTakeFirst();if(previous&&previous.operation!==operation)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');
  return idempotent(db,actorId,operation,key.data,protectedInput,async()=>{
   await sql`savepoint blacklist_write`.execute(db);
   try{const result=await perform(db,actorId);await db.insertInto('audit_event').values({actor_id:actorId,action:operation.split(':')[0]!,entity_type:result.entityType,entity_id:result.entityId,before_after:asJson(redactSensitive(result.audit)),request_id:request.id}).execute();await sql`set constraints all immediate`.execute(db);await sql`release savepoint blacklist_write`.execute(db);return {status:result.status,body:result.body};}
   catch(error){if(!(error instanceof ApiFailure)||error.status>=500)throw error;await sql`rollback to savepoint blacklist_write`.execute(db);await sql`release savepoint blacklist_write`.execute(db);return {status:error.status,body:asJson(createApiError(error.code,request.id,error.details))};}
  });
 });
}
export async function blacklistReceipt(runtime:Runtime,request:FastifyRequest,key:string){
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actorId=request.actor.id;
 return runtime.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',actorId).forShare().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('blacklist.manage'))throw new ApiFailure(403,'FORBIDDEN');const receipt=await db.selectFrom('idempotency').select(['response','status_code']).where('actor_id','=',actorId).where('key','=',key).where('operation','like','blacklist.%').executeTakeFirst();return BlacklistOperationReceiptSchema.parse(receipt?{state:'COMPLETED',status:receipt.status_code,body:receipt.response}:{state:'NOT_FOUND'});});
}
