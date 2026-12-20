import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { MINI_REAUTHENTICATE_MESSAGE, miniCapabilitiesForRoles } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { digest } from './security.js';
import { miniSessionDto } from './mini-authentication.js';
import { operationKey, requireWechat, wechatClock, wechatEvent } from './wechat-common.js';

export async function miniLogin(runtime:Runtime,request:FastifyRequest,code:string){
 const wechat=requireWechat(runtime),key=operationKey(request),codeHash=wechat.fingerprint('code',code);
 const reserved=await runtime.db.transaction().execute(async db=>{
  await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['mini-login',key])},0))`.execute(db);
  const old=await db.selectFrom('mini_auth_attempt').selectAll().where('id','=',key).executeTakeFirst();
  if(old){if(old.code_hmac!==codeHash)throw new ApiFailure(409,'IDEMPOTENCY_CONFLICT');return false;}
  if(await db.selectFrom('mini_auth_attempt').select('id').where('code_hmac','=',codeHash).executeTakeFirst())throw new ApiFailure(401,'WECHAT_CODE_INVALID');
  try{await db.insertInto('mini_auth_attempt').values({id:key,code_hmac:codeHash}).execute();}catch(error){if(typeof error==='object'&&error!==null&&'code'in error&&error.code==='23505')throw new ApiFailure(401,'WECHAT_CODE_INVALID');throw error;}return true;
 });
 if(!reserved)return{state:'REAUTHENTICATE' as const,message:MINI_REAUTHENTICATE_MESSAGE};
 try{
  // Exchange is outside every database transaction; the attempt already prevents duplicate consumption.
  const identity=await wechat.exchange(code),openidHash=wechat.fingerprint('openid',identity.openid),token=randomBytes(32).toString('hex');
  return await runtime.db.transaction().execute(async db=>{
   const candidate=await db.selectFrom('wechat_binding').select(['id','staff_id']).where('openid_hmac','=',openidHash).where('revoked_at','is',null).executeTakeFirst();
   if(candidate)await db.selectFrom('staff').select('id').where('id','=',candidate.staff_id).forUpdate().execute();
   const binding=candidate?await db.selectFrom('wechat_binding as b').innerJoin('staff as s','s.id','b.staff_id').select(['b.id','b.staff_id','s.name','s.status']).where('b.id','=',candidate.id).where('b.revoked_at','is',null).executeTakeFirst():undefined;
   if(binding&&binding.status!=='ACTIVE')throw new ApiFailure(403,'STAFF_DISABLED');
   const created=await wechatClock(db),expiresAt=new Date(created.getTime()+(binding?8*3600000:300000)),id=randomUUID();
   await db.insertInto('mini_session').values({id,token_hash:digest(token),code_hmac:codeHash,openid_hmac:openidHash,binding_id:binding?.id??null,purpose:binding?'HOUSEKEEPING':'BIND',created_at:created,expires_at:expiresAt}).execute();
   await db.updateTable('mini_auth_attempt').set({state:'SUCCEEDED',session_id:id}).where('id','=',key).where('state','=','PENDING').execute();
   await wechatEvent(runtime,db,request,binding?.staff_id??null,'mini.session.created','mini_session',id,{state:binding?'BOUND':'UNBOUND'},false);
   if(!binding)return{state:'UNBOUND' as const,token,expiresAt:expiresAt.toISOString()};
   const roles=(await db.selectFrom('staff_role').select('role').where('staff_id','=',binding.staff_id).execute()).map(row=>row.role);
   const session=miniSessionDto({id:binding.staff_id,name:binding.name,sessionId:id,bindingId:binding.id,roles,capabilities:miniCapabilitiesForRoles(roles),expiresAt});
   return{state:'BOUND' as const,token,expiresAt:expiresAt.toISOString(),session};
  });
 }catch(error){
  await runtime.db.transaction().execute(async db=>{const updated=await db.updateTable('mini_auth_attempt').set({state:'FAILED'}).where('id','=',key).where('state','=','PENDING').returning('id').executeTakeFirst();
   if(updated)await wechatEvent(runtime,db,request,null,'mini.login.failed','mini_auth_attempt',key,{code:error instanceof ApiFailure?error.code:'INTERNAL_ERROR'},false);});throw error;
 }
}
