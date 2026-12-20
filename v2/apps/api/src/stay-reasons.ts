import { randomUUID } from 'node:crypto';
import type { EncryptedDraftPayload } from '@hms/domain/server';
import type { PersonalDataServices } from './personal-data.js';
import type { ReservationTransaction } from './reservation-common.js';
import { ApiFailure } from './errors.js';
export const protectedStayReasonText='操作理由已受保护保存，请按业务事件核对。';
type ReasonPayload={reason:string;occurrenceReason?:string};
export type ProtectedStayReason={eventId:string;envelope:EncryptedDraftPayload};
type Context={actorId:string;services:PersonalDataServices|undefined;input:unknown;protectedReason?:ProtectedStayReason;payload?:ReasonPayload};
const contexts=new WeakMap<ReservationTransaction,Context>();
function reasons(input:unknown):ReasonPayload{
 const value=input!==null&&typeof input==='object'?input as Record<string,unknown>:{};
 const occurrence=value['occurrence'];const detail=occurrence!==null&&typeof occurrence==='object'?occurrence as Record<string,unknown>:{};
 return {reason:typeof value['reason']==='string'?value['reason']:'',...(detail['kind']==='BACKFILL'&&typeof detail['reason']==='string'?{occurrenceReason:detail['reason']}:{})};
}
export async function withStayReasonContext<T>(db:ReservationTransaction,actorId:string,services:PersonalDataServices|undefined,input:unknown,perform:()=>Promise<T>):Promise<T>{
 if(contexts.has(db))throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
 contexts.set(db,{actorId,services,input});try{return await perform();}finally{contexts.delete(db);}
}
function contextFor(db:ReservationTransaction,actorId:string){const context=contexts.get(db);if(!context||context.actorId!==actorId)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');return context;}
export function getStayPersonalData(db:ReservationTransaction,actorId:string):PersonalDataServices|undefined{return contextFor(db,actorId).services;}
/** Call before any user-reason sink. The outer team request supplies both its reason and nested backfill reason. */
export function prepareStayReasons(db:ReservationTransaction,actorId:string|null,input:unknown,options:{resolvedInput?:boolean}={}):ProtectedStayReason|undefined{
 const local=reasons(input),context=contexts.get(db);
 if(context&&context.actorId!==actorId)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
 const outer=options.resolvedInput?local:reasons(context?.input);
 const payload:ReasonPayload={reason:outer.reason||local.reason,...(outer.occurrenceReason!==undefined?{occurrenceReason:outer.occurrenceReason}:local.occurrenceReason!==undefined?{occurrenceReason:local.occurrenceReason}:{})};
 if(!payload.reason&&payload.occurrenceReason===undefined)return undefined;
 if(!actorId)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
 const active=contextFor(db,actorId);if(!active.services)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
 if(active.protectedReason){if(JSON.stringify(payload)!==JSON.stringify(active.payload))throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');return active.protectedReason;}
 const eventId=randomUUID(),envelope=active.services.auditReasons.encrypt(payload,{eventId,actorId});
 active.payload=payload;active.protectedReason={eventId,envelope};return active.protectedReason;
}
export function currentStayReason(db:ReservationTransaction,actorId:string|null):ProtectedStayReason|undefined{
 const context=contexts.get(db);if(context&&context.actorId!==actorId)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');return context?.protectedReason;
}
export function stayReasonDetails(db:ReservationTransaction,actorId:string|null){const value=currentStayReason(db,actorId);return value?{reason:protectedStayReasonText,reasonEventId:value.eventId}:{};}
