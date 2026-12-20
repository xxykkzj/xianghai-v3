import { sql } from 'kysely';
import type { ReportFacts } from '@hms/domain';
import type { ReservationDatabase } from './reservation-common.js';
import { dateInterval } from './reservation-common.js';
import { ApiFailure } from './errors.js';
export async function loadUnallocatedArrivals(db:ReservationDatabase,day:string):Promise<NonNullable<ReportFacts['unallocatedArrivals']>>{
 const people=await db.selectFrom('reservation_member as m').innerJoin('reservation as r','r.id','m.reservation_id').leftJoin('team as t','t.reservation_id','r.id')
  .select(['r.id','r.reference','r.source','m.person_id','m.during','t.category_id','t.category_name_snapshot'])
  .where('r.mode','=','PERSON').where('r.status','!=','CANCELLED').where('m.status','=','ACTIVE').where(sql<boolean>`lower(m.during)=${day}::date`)
  .where(eb=>eb.not(eb.exists(eb.selectFrom('room_stay_occupant as o').select('o.id').whereRef('o.member_id','=','m.id').where(inner=>inner.or([
   inner.and([inner('o.active','=',true),sql<boolean>`o.during @> ${day}::date`]),
   // Terminal decisions apply to their preserved plan, not an unrelated later member plan.
   inner.and([inner('o.release_kind','in',['UNUSED','NO_SHOW','CHECKED_OUT','CANCELLED','MOVED']),sql<boolean>`coalesce(o.original_during,o.during) && m.during`]),
   inner.and([inner('o.actual_check_in_at','is not',null),inner.or([inner('o.release_kind','is',null),inner('o.release_kind','!=','UNUSED')]),sql<boolean>`coalesce(o.original_during,o.during) && m.during`]),
  ])))))
  .orderBy('r.id').orderBy('m.id').limit(20001).execute();
 const blocks=await db.selectFrom('reservation as r').leftJoin('team as t','t.reservation_id','r.id')
  .select(['r.id','r.reference','r.source','r.during','t.category_id','t.category_name_snapshot'])
  .where('r.mode','=','ROOM_BLOCK').where('r.status','!=','CANCELLED').where(sql<boolean>`lower(r.during)=${day}::date`)
  .where(eb=>eb.not(eb.exists(eb.selectFrom('room_stay as s').select('s.id').whereRef('s.reservation_id','=','r.id').where(inner=>inner.or([
   inner.and([inner('s.active','=',true),sql<boolean>`s.during @> ${day}::date`]),
   inner.and([inner('s.status','in',['UNUSED','NO_SHOW','CHECKED_OUT','CANCELLED','MOVED']),sql<boolean>`coalesce(s.original_during,s.during) && r.during`]),
   inner.and([inner('s.actual_check_in_at','is not',null),inner('s.status','!=','UNUSED'),sql<boolean>`coalesce(s.original_during,s.during) && r.during`]),
  ])))))
  .orderBy('r.id').limit(20001).execute();
 if(people.length+blocks.length>20000)throw new ApiFailure(413,'REPORT_TOO_LARGE');
 const ids=[...new Set(people.map(p=>p.person_id))];
 // Used only for the global 'solely unallocated' note, never to erase another order's real pending arrival.
 const allocated=ids.length?await db.selectFrom('room_stay_occupant as o').innerJoin('room_stay as s','s.id','o.room_stay_id').innerJoin('room as room','room.id','s.room_id')
  .innerJoin('building as b','b.id','room.building_id').innerJoin('floor as f','f.id','room.floor_id')
  .select('o.person_id').distinct().where('o.person_id','in',ids).where('o.active','=',true).where('s.active','=',true)
  .where('o.actual_check_in_at','is',null).where('o.previous_occupant_id','is',null).where(sql<boolean>`lower(o.during)=${day}::date`)
  .where('room.kind','=','GUEST').where('room.archived_at','is',null).where('b.archived_at','is',null).where('f.archived_at','is',null).execute():[];
 const assigned=new Set(allocated.map(p=>p.person_id));
 return [...people.map(p=>({reservationId:p.id,reservationReference:p.reference,source:p.source,personId:p.person_id,during:dateInterval(p.during),teamCategoryId:p.category_id,teamCategoryNameSnapshot:p.category_name_snapshot,assignedElsewhere:assigned.has(p.person_id)})),
  ...blocks.map(p=>({reservationId:p.id,reservationReference:p.reference,source:p.source,personId:null,during:dateInterval(p.during),teamCategoryId:p.category_id,teamCategoryNameSnapshot:p.category_name_snapshot,assignedElsewhere:false}))];
}
