import { sql } from 'kysely';
import { z } from 'zod';
import { IdSchema, StayWorkKindSchema, StayWorklistQuerySchema, StayWorklistResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { readStaySettings } from './stay-settings.js';
import { safeReservationPersonalView } from './reservation-personal-view.js';
const CursorSchema=z.strictObject({v:z.literal(1),at:z.iso.datetime(),settings:z.number().int().positive(),filter:StayWorkKindSchema.nullable(),limit:z.number().int().min(1).max(100),stay:IdSchema,kind:StayWorkKindSchema,subject:IdSchema});
const zero='00000000-0000-0000-0000-000000000000';
type WorkRow={stay_id:string;reservation_id:string;reference:string;room_id:string;number:string;mode:'PERSON'|'ROOM_BLOCK';from:string;to:string;kind:z.infer<typeof StayWorkKindSchema>;subject_id:string;member_id:string|null;person_id:string|null;name:string|null};
function readCursor(after:string|undefined){
 if(!after)return null;
 try{const bytes=Buffer.from(after,'base64url');if(bytes.toString('base64url')!==after)throw new Error();return CursorSchema.parse(JSON.parse(bytes.toString('utf8')) as unknown);}catch{throw new ApiFailure(400,'VALIDATION_ERROR',{fields:[{field:'after',message:'待办分页位置无效，请刷新待办。'}]});}
}
const messages={ARRIVAL:'所列人员或房间仍待办理入住。',DEPARTURE:'计划今天离开，请核对实际退房。',OVERDUE:'已超过计划离开日，仍未退房；请前台核对。',NO_SHOW_BLOCKED:'已过未到判定时间，原卡尚未处理，系统保留占用。',PENDING_RETURN:'原住宿段仍有卡待收回，请逐张核对。'};
/** Filter actual work before applying a bounded keyset page; each PERSON item represents one occupant. */
export async function stayWorklist(runtime:Runtime,query:z.infer<typeof StayWorklistQuerySchema>,now=new Date()){
 return runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db=>{
  const {settings}=await readStaySettings(db),cursor=readCursor(query.after),today=businessDateAt(now);
  if(cursor&&(cursor.filter!==(query.kind??null)||cursor.limit!==query.limit))throw new ApiFailure(400,'VALIDATION_ERROR',{fields:[{field:'after',message:'筛选或每页数量已改变，请从第一页查看。'}]});
  if(cursor&&(businessDateAt(new Date(cursor.at))!==today||cursor.settings!==settings.version||new Date(cursor.at)>now))throw new ApiFailure(409,'STALE_VERSION');
  const at=cursor?new Date(cursor.at):now;
  const localTime=new Date(at.getTime()+8*60*60*1000).toISOString().slice(11,16);
  // These predicates mirror evaluateStayRules: overdue is based on actual-open facts,
  // and blocked no-show remains actionable after the entire planned range has elapsed.
  const rows=(await sql<WorkRow>`with subjects as (
   select s.id stay_id,s.reservation_id,s.room_id,r.reference,r.mode,room.number,o.id subject_id,o.member_id,o.person_id,m.name_snapshot name,o.during,o.actual_check_in_at arrived,o.actual_check_out_at departed,s.capacity_retained
   from room_stay s join reservation r on r.id=s.reservation_id join room on room.id=s.room_id
   join room_stay_occupant o on o.room_stay_id=s.id join reservation_member m on m.id=o.member_id
   where r.mode='PERSON' and s.active and o.active and not isempty(o.during)
   union all
   select s.id,s.reservation_id,s.room_id,r.reference,r.mode,room.number,${zero}::uuid,null::uuid,null::uuid,null::text,s.during,s.actual_check_in_at,s.actual_check_out_at,s.capacity_retained
   from room_stay s join reservation r on r.id=s.reservation_id join room on room.id=s.room_id
   where r.mode='ROOM_BLOCK' and s.active and not isempty(s.during)
  ), work as (
   select s.stay_id,s.reservation_id,s.room_id,s.reference,s.mode,s.number,s.subject_id,s.member_id,s.person_id,s.name,lower(s.during)::text "from",upper(s.during)::text "to",k.kind
   from subjects s cross join lateral (values
    ('ARRIVAL',s.arrived is null and s.departed is null and not s.capacity_retained and lower(s.during)<=${today}::date and ${today}::date<upper(s.during)),
    ('DEPARTURE',s.arrived is not null and s.departed is null and upper(s.during)=${today}::date),
    ('OVERDUE',s.arrived is not null and s.departed is null and upper(s.during)<${today}::date),
    ('NO_SHOW_BLOCKED',s.arrived is null and s.departed is null and not s.capacity_retained and ${settings.noShowEnabled} and (lower(s.during)<${today}::date or (lower(s.during)=${today}::date and ${localTime}>=${settings.noShowLocalTime})) and exists(select 1 from key_card c where c.room_stay_id=s.stay_id and c.state in ('ISSUED','LOST')))
   ) k(kind,needed) where k.needed
   union all
   select s.id,s.reservation_id,s.room_id,r.reference,r.mode,room.number,${zero}::uuid,null::uuid,null::uuid,null::text,coalesce(lower(s.during),s.empty_on)::text,coalesce(upper(s.during),s.empty_on)::text,'PENDING_RETURN'
   from room_stay s join reservation r on r.id=s.reservation_id join room on room.id=s.room_id
   where exists(select 1 from key_card c where c.room_stay_id=s.id and c.state in ('ISSUED','LOST') and c.return_required_at is not null)
  ) select * from work where (${query.kind??null}::text is null or kind=${query.kind??null})
   ${cursor?sql`and (stay_id,kind collate "C",subject_id)>(${cursor.stay}::uuid,${cursor.kind}::text collate "C",${cursor.subject}::uuid)`:sql``}
   order by stay_id,kind collate "C",subject_id limit ${query.limit+1}`.execute(db)).rows;
  const page=rows.slice(0,query.limit),reservations=[...new Set(page.map(row=>row.reservation_id))].map(id=>({id,members:page.filter(row=>row.reservation_id===id&&row.member_id!==null&&row.person_id!==null&&row.name!==null).map(row=>({id:row.member_id!,personId:row.person_id!,name:row.name!}))}));
  const safe=z.object({reservations:z.array(z.object({id:IdSchema,members:z.array(z.object({id:IdSchema,personId:IdSchema,name:z.string()}))}))}).parse(await safeReservationPersonalView(db,runtime,{reservations}));
  const names=new Map(safe.reservations.flatMap(r=>r.members.map(m=>[m.id,m.name] as const)));
  const last=page.at(-1);
  return StayWorklistResponseSchema.parse({businessDate:today,asOf:at.toISOString(),items:page.map(row=>({stayId:row.stay_id,reservationId:row.reservation_id,reservationReference:row.reference,roomId:row.room_id,roomNumber:row.number,mode:row.mode,during:{from:row.from,to:row.to},kind:row.kind,occupantIds:row.subject_id===zero?[]:[row.subject_id],person:row.member_id&&row.person_id?{occupantId:row.subject_id,memberId:row.member_id,personId:row.person_id,name:names.get(row.member_id)!}:null,message:messages[row.kind]})),nextCursor:rows.length>query.limit&&last?Buffer.from(JSON.stringify({v:1,at:at.toISOString(),settings:settings.version,filter:query.kind??null,limit:query.limit,stay:last.stay_id,kind:last.kind,subject:last.subject_id})).toString('base64url'):null});
 });
}
