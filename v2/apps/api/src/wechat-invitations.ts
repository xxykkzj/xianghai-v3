import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { WechatBindingSchema, WechatInvitationSchema, capabilitiesForRoles } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { authenticate } from './authentication.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { requireWechat, wechatClock, wechatEvent, wechatWrite, type WechatDb } from './wechat-common.js';
import { redactSensitiveText } from '@hms/domain';
export async function invitationView(db:WechatDb,id:string){
 const row=await db.selectFrom('invitation as i').innerJoin('staff as s','s.id','i.staff_id').selectAll('i').select('s.name').where('i.id','=',id).executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');
 return WechatInvitationSchema.parse({id:row.id,staff:{id:row.staff_id,name:redactSensitiveText(row.name)},createdAt:row.created_at.toISOString(),expiresAt:row.expires_at.toISOString(),state:row.consumed_at?'CONSUMED':row.revoked_at?'REVOKED':row.expires_at<=await wechatClock(db)?'EXPIRED':'ACTIVE'});
}
export async function bindingView(db:WechatDb,id:string){
 const row=await db.selectFrom('wechat_binding as b').innerJoin('staff as s','s.id','b.staff_id').selectAll('b').select('s.name').where('b.id','=',id).executeTakeFirst();if(!row)throw new ApiFailure(404,'NOT_FOUND');
 return WechatBindingSchema.parse({id:row.id,version:row.version,staff:{id:row.staff_id,name:redactSensitiveText(row.name)},createdAt:row.created_at.toISOString(),revokedAt:row.revoked_at?.toISOString()??null});
}
export async function createWechatInvitation(runtime:Runtime,request:FastifyRequest,staffId:string){
 const wechat=requireWechat(runtime);let issuedCode:string|null=null;
 const outcome=await wechatWrite(runtime,request,'wechat.invitation.created',{staffId},[staffId],async(db,actor)=>{
  const staff=await db.selectFrom('staff').select('status').where('id','=',staffId).executeTakeFirst();if(!staff)throw new ApiFailure(404,'NOT_FOUND');if(staff.status!=='ACTIVE')throw new ApiFailure(403,'STAFF_DISABLED');
  if(await db.selectFrom('wechat_binding').select('id').where('staff_id','=',staffId).where('revoked_at','is',null).executeTakeFirst())throw new ApiFailure(409,'WECHAT_BINDING_CONFLICT');
  const now=await wechatClock(db);await db.updateTable('invitation').set({revoked_at:now}).where('staff_id','=',staffId).where('consumed_at','is',null).where('revoked_at','is',null).execute();
  const code=randomBytes(32).toString('base64url'),id=randomUUID();await db.insertInto('invitation').values({id,staff_id:staffId,code_hmac:wechat.fingerprint('invitation',code),created_by:actor,created_at:now,expires_at:new Date(now.getTime()+600000)}).execute();
  await wechatEvent(runtime,db,request,actor,'wechat.invitation.created','invitation',id,{staffId});
  const body=asJson({invitation:await invitationView(db,id),code:null,codeAvailable:false});issuedCode=code;return{status:201,body};
 });
 if(outcome.status===201&&issuedCode!==null)return{...outcome,body:asJson({...outcome.body as object,code:issuedCode,codeAvailable:true})};return outcome;
}
export async function revokeWechatInvitation(runtime:Runtime,request:FastifyRequest,id:string){
 const invitation=await runtime.db.selectFrom('invitation').select('staff_id').where('id','=',id).executeTakeFirst();if(!invitation)throw new ApiFailure(404,'NOT_FOUND');
 return wechatWrite(runtime,request,`wechat.invitation.revoked:${id}`,{},[invitation.staff_id],async(db,actor)=>{
  const current=await db.selectFrom('invitation').selectAll().where('id','=',id).forUpdate().executeTakeFirstOrThrow();
  if(current.consumed_at)throw new ApiFailure(409,'WECHAT_INVITATION_USED');
  if(!current.revoked_at){await db.updateTable('invitation').set({revoked_at:await wechatClock(db)}).where('id','=',id).execute();await wechatEvent(runtime,db,request,actor,'wechat.invitation.revoked','invitation',id,{staffId:current.staff_id});}
  return{status:200,body:asJson({invitation:await invitationView(db,id)})};
 });
}
export async function revokeWechatBinding(runtime:Runtime,request:FastifyRequest,id:string,expectedVersion:number){
 const binding=await runtime.db.selectFrom('wechat_binding').select('staff_id').where('id','=',id).executeTakeFirst();if(!binding)throw new ApiFailure(404,'NOT_FOUND');
 return wechatWrite(runtime,request,`wechat.binding.revoked:${id}`,{expectedVersion},[binding.staff_id],async(db,actor)=>{
  const current=await db.selectFrom('wechat_binding').selectAll().where('id','=',id).forUpdate().executeTakeFirstOrThrow();requireVersion(current.version,expectedVersion);
  if(current.revoked_at)throw new ApiFailure(409,'WECHAT_BINDING_CONFLICT');const now=await wechatClock(db);
  await db.updateTable('wechat_binding').set({revoked_at:now,revoked_by:actor,version:sql<number>`version+1`}).where('id','=',id).execute();
  await db.updateTable('mini_session').set({revoked_at:now}).where('binding_id','=',id).where('revoked_at','is',null).execute();
  await db.updateTable('invitation').set({revoked_at:now}).where('staff_id','=',current.staff_id).where('consumed_at','is',null).where('revoked_at','is',null).execute();
  await wechatEvent(runtime,db,request,actor,'wechat.binding.revoked','wechat_binding',id,{staffId:current.staff_id});return{status:200,body:asJson({binding:await bindingView(db,id)})};
 });
}
export async function wechatOperationReceipt(runtime:Runtime,request:FastifyRequest,key:string){
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const id=request.actor.id;
 return runtime.db.transaction().execute(async db=>{await db.selectFrom('staff').select('id').where('id','=',id).forShare().execute();const actor=await authenticate(db,request);if(!capabilitiesForRoles(actor.roles).includes('wechat.bindings.manage'))throw new ApiFailure(403,'FORBIDDEN');
  const value=await db.selectFrom('idempotency').select(['response','status_code']).where('actor_id','=',id).where('key','=',key).where('operation','like','wechat.%').executeTakeFirst();return value?{state:'COMPLETED' as const,status:value.status_code,body:value.response}:{state:'NOT_FOUND' as const};});
}
