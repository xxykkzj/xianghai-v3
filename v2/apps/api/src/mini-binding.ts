import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { createApiError } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { idempotent } from './mutations.js';
import { miniSessionRecord, authenticateMini } from './mini-authentication.js';
import { operationKey, requireWechat, wechatClock, wechatEvent } from './wechat-common.js';
import { redactSensitiveText } from '@hms/domain';
export async function bindMiniSession(runtime:Runtime,request:FastifyRequest,invitationCode:string){
 const wechat=requireWechat(runtime),key=operationKey(request),initial=await miniSessionRecord(runtime.db,request),hash=wechat.fingerprint('invitation',invitationCode);
 const candidate=await runtime.db.selectFrom('invitation').select(['id','staff_id']).where('code_hmac','=',hash).executeTakeFirst();if(!candidate)throw new ApiFailure(404,'NOT_FOUND');
 return runtime.db.transaction().execute(async db=>{
  await db.selectFrom('staff').select('id').where('id','=',candidate.staff_id).forUpdate().execute();
  const session=await db.selectFrom('mini_session').selectAll().where('id','=',initial.id).forUpdate().executeTakeFirstOrThrow();
  if(session.revoked_at||session.expires_at<=await wechatClock(db))throw new ApiFailure(401,'SESSION_EXPIRED');
  const staff=await db.selectFrom('staff').select(['name','status']).where('id','=',candidate.staff_id).executeTakeFirstOrThrow();if(staff.status!=='ACTIVE')throw new ApiFailure(403,'STAFF_DISABLED');
  if(session.purpose==='HOUSEKEEPING'){const actor=await authenticateMini(db,request);if(actor.id!==candidate.staff_id)throw new ApiFailure(409,'WECHAT_BINDING_CONFLICT');}
  return idempotent(db,candidate.staff_id,`mini.binding:${session.id}`,key,{invitationDigest:hash},async()=>{
   await sql`savepoint mini_bind`.execute(db);
   try{
    const invite=await db.selectFrom('invitation').selectAll().where('id','=',candidate.id).forUpdate().executeTakeFirstOrThrow(),now=await wechatClock(db);
    if(invite.consumed_at)throw new ApiFailure(409,'WECHAT_INVITATION_USED');if(invite.revoked_at)throw new ApiFailure(409,'WECHAT_INVITATION_REVOKED');if(invite.expires_at<=now)throw new ApiFailure(409,'WECHAT_INVITATION_EXPIRED');
    if(session.purpose!=='BIND'||await db.selectFrom('wechat_binding').select('id').where('revoked_at','is',null).where(eb=>eb.or([eb('staff_id','=',invite.staff_id),eb('openid_hmac','=',session.openid_hmac)])).executeTakeFirst())throw new ApiFailure(409,'WECHAT_BINDING_CONFLICT');
    const bindingId=randomUUID();await db.insertInto('wechat_binding').values({id:bindingId,staff_id:invite.staff_id,openid_hmac:session.openid_hmac}).execute();
    await db.updateTable('invitation').set({consumed_at:now,consumed_binding_id:bindingId}).where('id','=',invite.id).execute();
    await db.updateTable('mini_session').set({binding_id:bindingId,purpose:'HOUSEKEEPING',expires_at:new Date(now.getTime()+8*3600000)}).where('id','=',session.id).execute();
    await wechatEvent(runtime,db,request,invite.staff_id,'wechat.binding.created','wechat_binding',bindingId,{staffId:invite.staff_id});
    await sql`set constraints all immediate`.execute(db);await sql`release savepoint mini_bind`.execute(db);
    return{status:200,body:asJson({bound:true,bindingId,staff:{id:invite.staff_id,name:redactSensitiveText(staff.name)}})};
   }catch(error){const failure=error instanceof ApiFailure?error:typeof error==='object'&&error!==null&&'code'in error&&error.code==='23505'?new ApiFailure(409,'WECHAT_BINDING_CONFLICT'):undefined;if(!failure)throw error;
    await sql`rollback to savepoint mini_bind`.execute(db);await sql`release savepoint mini_bind`.execute(db);return{status:failure.status,body:asJson(createApiError(failure.code,request.id))};}
  });
 });
}
export async function logoutMini(runtime:Runtime,request:FastifyRequest){
 operationKey(request);const initial=await miniSessionRecord(runtime.db,request,true);
 return runtime.db.transaction().execute(async db=>{
  // Logout also accepts an already expired/revoked token, without granting task authority.
  const binding=initial.binding_id?await db.selectFrom('wechat_binding').select('staff_id').where('id','=',initial.binding_id).executeTakeFirst():undefined;
  if(binding)await db.selectFrom('staff').select('id').where('id','=',binding.staff_id).forUpdate().execute();
  const session=await db.selectFrom('mini_session').selectAll().where('id','=',initial.id).forUpdate().executeTakeFirstOrThrow();
  if(!session.revoked_at){await db.updateTable('mini_session').set({revoked_at:await wechatClock(db)}).where('id','=',session.id).execute();await wechatEvent(runtime,db,request,binding?.staff_id??null,'mini.session.ended','mini_session',session.id,{ended:true},false);}
  return{ok:true as const};
 });
}
