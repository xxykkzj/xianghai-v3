import type { FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '@hms/db';
import { capabilitiesForRoles, type Capability } from '@hms/contracts';
import { authenticate } from './authentication.js';
import { authenticateMini, type MiniActor } from './mini-authentication.js';
import { ApiFailure } from './errors.js';
export interface TaskActor {id:string;capabilities:Capability[];audience:'WEB'|'MINIPROGRAM';sessionId:string;bindingId:string|null}
const mini=(actor:MiniActor):TaskActor=>({id:actor.id,capabilities:actor.capabilities,audience:'MINIPROGRAM',sessionId:actor.sessionId,bindingId:actor.bindingId});
export function initialTaskActor(request:FastifyRequest):TaskActor{
 if(request.miniActor)return mini(request.miniActor);
 const actor=request.actor;if(!actor)throw new ApiFailure(401,'AUTH_REQUIRED');
 return{id:actor.id,capabilities:capabilitiesForRoles(actor.roles),audience:'WEB',sessionId:actor.sessionId,bindingId:null};
}
export async function authenticateTaskActor(db:Kysely<Database>,request:FastifyRequest):Promise<TaskActor>{
 if(request.miniActor)return mini(await authenticateMini(db,request));
 if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');const actor=await authenticate(db,request);
 return{id:actor.id,capabilities:capabilitiesForRoles(actor.roles),audience:'WEB',sessionId:actor.sessionId,bindingId:null};
}
