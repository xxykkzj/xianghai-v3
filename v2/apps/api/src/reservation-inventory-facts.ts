import { sql } from 'kysely';
import { ApiFailure } from './errors.js';
import { businessDateAt } from '@hms/domain';
import { dateInterval } from './reservation-common.js';
import { emptyActivity, type InventoryFactsSource, type InventoryUse } from './inventory-facts.js';
/** Index once without sorting: per-parent facts retain their database result order. */
function groupFactsBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
 const groups = new Map<string, T[]>();
 for (const row of rows) { const id = key(row), group = groups.get(id); if (group) group.push(row); else groups.set(id, [row]); }
 return groups;
}
/** Planned holds, each person's actual timeline, and cleaning are independent authoritative facts. */
export const reservationInventoryFacts: InventoryFactsSource = async (db, roomIds, window) => {
 if(!roomIds.length)return new Map();
 if(window && (!Number.isSafeInteger(window.maxRows)||window.maxRows<1))throw new ApiFailure(400,'VALIDATION_ERROR');
 let stayQuery=db.selectFrom('room_stay as s').innerJoin('reservation as r','r.id','s.reservation_id').selectAll('s').select(['r.reference','r.mode']).where('s.room_id','in',[...roomIds]);
 if(window)stayQuery=stayQuery.where(eb=>eb.or([
  sql<boolean>`s.during && daterange(${window.from}::date,${window.to}::date,'[)')`,
  eb.and([eb('s.actual_check_in_at','<',new Date(`${window.to}T00:00:00+08:00`)),eb.or([eb('s.actual_check_out_at','is',null),eb('s.actual_check_out_at','>=',new Date(`${window.from}T00:00:00+08:00`))])]),
 ])).limit(window.maxRows+1);
 const stays=await stayQuery.execute();
 if(window&&stays.length>window.maxRows)throw new ApiFailure(413,'REPORT_TOO_LARGE');
 const ids=stays.map(s=>s.id);
 let occupantQuery=db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id','in',ids.length?ids:['00000000-0000-0000-0000-000000000000']);
 let holdQuery=db.selectFrom('bed_hold').select(['room_stay_id','bed_id','occupant_id','active']).where('room_stay_id','in',ids.length?ids:['00000000-0000-0000-0000-000000000000']);
 const dirtyAt=sql<Date>`coalesce((select min(source.occurred_at) from task_source source where source.task_id=task.id),task.created_at)`;
 let taskQuery=db.selectFrom('task').select(['room_id','created_at','completed_at','status']).select(dirtyAt.as('dirty_at')).where('room_id','in',[...roomIds]).where('type','=','CLEANING').where('status','!=','CANCELLED');
 let maintenanceQuery=db.selectFrom('task').select(['room_id','blocking_from','blocking_released_at']).where('room_id','in',[...roomIds]).where('closure_id','is not',null);
 if(window){
  const from=new Date(`${window.from}T00:00:00+08:00`),to=new Date(`${window.to}T00:00:00+08:00`);
  occupantQuery=occupantQuery.limit(window.maxRows+1);holdQuery=holdQuery.limit(window.maxRows+1);
  taskQuery=taskQuery.where(dirtyAt,'<',to).where(eb=>eb.or([eb('completed_at','is',null),eb('completed_at','>=',from)])).limit(window.maxRows+1);
  maintenanceQuery=maintenanceQuery.where('blocking_from','<',to).where(eb=>eb.or([eb('blocking_released_at','is',null),eb('blocking_released_at','>=',from)])).limit(window.maxRows+1);
 }
 const [occupants,holds,tasks,maintenance]=await Promise.all([ids.length?occupantQuery.execute():[],ids.length?holdQuery.execute():[],taskQuery.execute(),maintenanceQuery.execute()]);
 if(window&&[occupants,holds,tasks,maintenance].some(rows=>rows.length>window.maxRows))throw new ApiFailure(413,'REPORT_TOO_LARGE');
 const staysByRoom=groupFactsBy(stays,s=>s.room_id),peopleByStay=groupFactsBy(occupants,o=>o.room_stay_id),bedsByStay=groupFactsBy(holds,h=>h.room_stay_id);
 const tasksByRoom=groupFactsBy(tasks,t=>t.room_id),maintenanceByRoom=groupFactsBy(maintenance,t=>t.room_id);
 return new Map(roomIds.map(roomId=>{
  const activity=emptyActivity();activity.actualOccupancies=[];activity.maintenance=(maintenanceByRoom.get(roomId)??[]).filter(t=>t.blocking_from!==null).map(t=>({from:t.blocking_from!.toISOString(),releasedAt:t.blocking_released_at?.toISOString()??null}));
  for(const s of staysByRoom.get(roomId)??[]){
   const people=peopleByStay.get(s.id)??[];const beds=bedsByStay.get(s.id)??[];const originalBedCount=new Set(beds.map(b=>b.bed_id)).size;
   if(s.active){
    const during=dateInterval(s.during);const active=people.filter(o=>o.active);const actual=active.filter(o=>o.actual_check_in_at!==null&&o.actual_check_out_at===null);const activeBeds=beds.filter(h=>h.active);
    const common={reservationId:s.reservation_id,reservationReference:s.reference,startDate:during.from,endDate:during.to,gender:s.gender_key,unknownReason:null};
    if(s.mode==='PERSON'&&!s.exclusive){
     activity.uses.push(...active.map((o):InventoryUse=>{const range=dateInterval(o.during);return {...common,startDate:range.from,endDate:range.to,status:o.actual_check_in_at&&o.actual_check_out_at===null?'IN_HOUSE':'RESERVED',actualStartDate:o.actual_check_in_at?businessDateAt(o.actual_check_in_at):null,actualEndDate:o.actual_check_out_at?businessDateAt(o.actual_check_out_at):null,bedIds:[o.bed_id],people:o.actual_check_in_at&&o.actual_check_out_at===null?1:0,occupiedBeds:o.actual_check_in_at&&o.actual_check_out_at===null?1:0,heldBeds:1};}));
    }else activity.uses.push({...common,status:s.status as 'RESERVED'|'IN_HOUSE',actualStartDate:s.actual_check_in_at?businessDateAt(s.actual_check_in_at):null,actualEndDate:s.actual_check_out_at?businessDateAt(s.actual_check_out_at):null,bedIds:activeBeds.map(b=>b.bed_id),people:s.mode==='ROOM_BLOCK'?null:actual.length,occupiedBeds:s.mode==='ROOM_BLOCK'?null:actual.length,heldBeds:activeBeds.length,unknownReason:s.mode==='ROOM_BLOCK'?'团队按房安排，实际入住人数和床位未登记。':null});
   }
   if(s.mode==='ROOM_BLOCK'&&s.status!=='UNUSED'&&s.actual_check_in_at)activity.actualOccupancies.push({from:businessDateAt(s.actual_check_in_at),to:s.actual_check_out_at?businessDateAt(s.actual_check_out_at):null,people:null,occupiedBeds:null,heldBeds:originalBedCount,unknownReason:'团队按房安排，实际入住人数和床位未登记。'});
   if(s.mode==='PERSON')for(const o of people.filter(o=>o.actual_check_in_at!==null&&o.release_kind!=='UNUSED'))activity.actualOccupancies.push({from:businessDateAt(o.actual_check_in_at!),to:o.actual_check_out_at?businessDateAt(o.actual_check_out_at):null,people:1,occupiedBeds:1,heldBeds:s.exclusive?originalBedCount:1,unknownReason:null});
  }
  activity.cleaning=(tasksByRoom.get(roomId)??[]).map(t=>({from:businessDateAt(t.dirty_at),completedOn:t.completed_at?businessDateAt(t.completed_at):null}));return [roomId,activity];
 }));
};
