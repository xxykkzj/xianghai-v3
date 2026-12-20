import type { FastifyRequest } from 'fastify';
import { sql, type Kysely } from 'kysely';
import type { Database } from '@hms/db';
import { MiniSessionSchema, miniCapabilitiesForRoles, MINI_CAPABILITIES, type MiniCapability, type MiniSession, type Role } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { digest } from './security.js';
export const MINI_ALLOWED_CAPABILITIES = MINI_CAPABILITIES;
export interface MiniActor {id:string;name:string;sessionId:string;bindingId:string;roles:Role[];capabilities:MiniCapability[];expiresAt:Date}
declare module 'fastify' {interface FastifyRequest {miniActor?:MiniActor}}
export function miniBearer(request:FastifyRequest){const header=request.headers.authorization;if(typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/.test(header))throw new ApiFailure(401,'AUTH_REQUIRED');return header.slice(7);}
export async function miniSessionRecord(db:Kysely<Database>,request:FastifyRequest,allowRevoked=false){
 const session=await db.selectFrom('mini_session').selectAll().select(sql<Date>`clock_timestamp()`.as('databaseNow')).where('token_hash','=',digest(miniBearer(request))).executeTakeFirst();
 if(!session)throw new ApiFailure(401,'SESSION_EXPIRED');
 if(session.binding_id!==null){
  const binding=await db.selectFrom('wechat_binding as b').innerJoin('staff as s','s.id','b.staff_id').select(['b.staff_id','b.openid_hmac','s.status']).where('b.id','=',session.binding_id).executeTakeFirst();
  if(binding?.openid_hmac===session.openid_hmac){request.auditPrincipal=binding.staff_id;if(!allowRevoked&&binding.status!=='ACTIVE')throw new ApiFailure(403,'STAFF_DISABLED');}
 }
 if(!allowRevoked&&(session.revoked_at!==null||session.expires_at<=session.databaseNow))throw new ApiFailure(401,'SESSION_EXPIRED');
 return session;
}
export async function authenticateMini(db:Kysely<Database>,request:FastifyRequest):Promise<MiniActor>{
 const session=await miniSessionRecord(db,request);if(session.purpose!=='HOUSEKEEPING'||session.binding_id===null)throw new ApiFailure(403,'MINI_BINDING_REQUIRED');
 const binding=await db.selectFrom('wechat_binding as b').innerJoin('staff as s','s.id','b.staff_id').select(['b.id','b.staff_id','b.openid_hmac','b.revoked_at','s.status','s.name']).where('b.id','=',session.binding_id).executeTakeFirst();
 if(!binding||binding.revoked_at!==null||binding.openid_hmac!==session.openid_hmac)throw new ApiFailure(401,'SESSION_EXPIRED');
 if(binding.status!=='ACTIVE')throw new ApiFailure(403,'STAFF_DISABLED');
 const account=await db.selectFrom('employee_account').select('must_change_password').where('staff_id','=',binding.staff_id).executeTakeFirst();
 if(account?.must_change_password)throw new ApiFailure(403,'ACCOUNT_PASSWORD_REQUIRED');
 const roles=(await db.selectFrom('staff_role').select('role').where('staff_id','=',binding.staff_id).orderBy('role').execute()).map(r=>r.role);
 return{id:binding.staff_id,name:binding.name,sessionId:session.id,bindingId:binding.id,roles,capabilities:miniCapabilitiesForRoles(roles),expiresAt:session.expires_at};
}
export function miniSessionDto(actor:MiniActor):MiniSession{return MiniSessionSchema.parse({scope:'MINIPROGRAM',staff:{id:actor.id,name:redactSensitiveText(actor.name),status:'ACTIVE'},bindingId:actor.bindingId,capabilities:actor.capabilities,expiresAt:actor.expiresAt.toISOString()});}
