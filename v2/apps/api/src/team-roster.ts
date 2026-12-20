import { lockBlacklistCatalog } from './blacklist-lock.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { maskIdentityDocument } from '@hms/domain';
import type { Runtime } from './runtime.js';
import type { ReservationTransaction,ReservationChange } from './reservation-common.js';
import { dateInterval,pgRange } from './reservation-common.js';
import { ApiFailure } from './errors.js';
import { asJson,requireVersion } from './inventory-common.js';
import { lockReservation,requireCardsReturned } from './reservation-locks.js';
import { decryptDraft } from './reservation-drafts.js';
import { persistMembers } from './reservation-people.js';
import { memberFacts,reservationView } from './reservation-read.js';
import { saveTeamMetadata } from './team-categories.js';
import { releaseStay } from './reservation-allocation.js';
export async function updateTeamRoster(db:ReservationTransaction,runtime:Runtime,id:string,actorId:string,input:{expectedVersion:number;draftId:string;draftVersion:number}):Promise<ReservationChange>{
 await lockBlacklistCatalog(db,'share');
 const reservation=await lockReservation(db,id,input.expectedVersion);
 if(reservation.source!=='TEAM'||reservation.status!=='ACTIVE')throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'只可修改有效团队订单的名单。'});
 const draft=await db.selectFrom('reservation_draft').selectAll().where('id','=',input.draftId).where('actor_id','=',actorId).forUpdate().executeTakeFirst();
 if(!draft)throw new ApiFailure(404,'NOT_FOUND');
 if(draft.reservation_id!==id||draft.reservation_version!==reservation.version)throw new ApiFailure(409,'STALE_VERSION');requireVersion(draft.version,input.draftVersion);
 const payload=decryptDraft(runtime,draft),during=dateInterval(reservation.during);
 if(payload.source!==reservation.source||payload.mode!==reservation.mode)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'团队订单不能改变来源或管理方式。'});
 const dateChanged=payload.during.from!==during.from||payload.during.to!==during.to;
 const replacedStayIds:string[]=[];
 if(dateChanged){
  // Include ended/corrected history: RESERVED or UNUSED can still have an actual arrival.
  const stays=await db.selectFrom('room_stay').select(['id','status','actual_check_in_at']).where('reservation_id','=',id).execute();
  const arrivedOccupant=await db.selectFrom('room_stay_occupant').select('id').where('reservation_id','=',id).where('actual_check_in_at','is not',null).executeTakeFirst();
  if(arrivedOccupant||stays.some(stay=>stay.actual_check_in_at!==null||['IN_HOUSE','CHECKED_OUT','MOVED'].includes(stay.status)))throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'已有住宿段入住过，整单日期不能修改；请在房间操作中调整具体住宿。'});
  replacedStayIds.push(...stays.filter(stay=>stay.status==='RESERVED').map(stay=>stay.id).sort());
  await requireCardsReturned(db,replacedStayIds);
 }
 const oldActiveMembers=await db.selectFrom('reservation_member').select('id').where('reservation_id','=',id).where('status','=','ACTIVE').execute();
 const preserve=new Set<string>();
 if(reservation.mode==='PERSON'){
  const history=await db.selectFrom('room_stay_occupant').select('member_id').where('reservation_id','=',id).execute();history.forEach(o=>preserve.add(o.member_id));
  const old=await memberFacts(db,id);
  for(const memberId of preserve){const before=old.find(m=>m.id===memberId),after=payload.members.find(m=>m.id===memberId);if(!before)throw new Error('TEAM_MEMBER_HISTORY_INVALID');
   const doc=after?maskIdentityDocument(after.document):null;
   if(!after||after.personId!==before.person_id||after.name!==before.name_snapshot||after.gender!==before.gender_snapshot||after.phone!==before.phone_snapshot||!doc||(doc.protected?doc.type:null)!==before.document_type_snapshot||(doc.protected?doc.masked:null)!==before.document_masked_snapshot)
    throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{memberId,reason:'已有住宿安排或历史的成员须保留原名单信息；可继续添加尚未安排的成员。'});
  }
 }
 for(const stayId of replacedStayIds)await releaseStay(db,stayId,'REPLACED','团队整单日期已修改，待重新分房',actorId);
 await saveTeamMetadata(db,id,reservation.source,payload.team);
 await persistMembers(db,runtime,id,payload,preserve);
 // Preserve identity snapshots and historical occupant intervals; only the current roster dates follow the order.
 if(dateChanged&&preserve.size)await db.updateTable('reservation_member').set({during:pgRange(payload.during),version:sql<number>`version+1`,updated_at:new Date()}).where('id','in',[...preserve]).where('reservation_id','=',id).execute();
 await db.updateTable('reservation').set({during:pgRange(payload.during),contact:asJson(payload.contact),referrer:payload.referrer,remarks:payload.remarks,version:reservation.version+1,updated_at:new Date()}).where('id','=',id).execute();
 await db.updateTable('reservation_draft').set({reservation_version:reservation.version+1,updated_at:new Date()}).where('id','=',draft.id).execute();
 const details={version:reservation.version+1,teamRoster:true,memberCount:payload.members.length,memberIds:[...new Set([...oldActiveMembers.map(m=>m.id),...payload.members.map(m=>m.id)])],dateChanged,replacedStayIds,...(dateChanged?{beforeDuring:during,afterDuring:payload.during}:{})};
 await db.insertInto('reservation_event').values({id:randomUUID(),reservation_id:id,type:'UPDATED',actor_id:actorId,details}).execute();
 return {status:200,body:asJson(await reservationView(db,id)),entityType:'reservation',entityId:id,audit:details};
}
