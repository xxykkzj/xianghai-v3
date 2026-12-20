import { sql, type Kysely, type Transaction, type Selectable } from 'kysely';
import type { Database, JsonValue } from '@hms/db';
import { redactSensitive } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { projectAuditDetails } from './audit-projection.js';

type Db = Transaction<Database>;
type Target = { type: 'room' | 'person' | 'reservation'; id: string };
type Scope = {
 target: Target; stays: string[]; occupants: string[]; members: string[]; people: string[]; rooms: string[];
 reservations: string[]; cards: string[]; tasks: string[]; commands: string[]; preparations: string[]; intents: string[]; exports: string[];
};
type ScopeKey = Exclude<keyof Scope, 'target'>;
const relationNames: Record<ScopeKey, string> = {
 stays:'audit_target_stays',occupants:'audit_target_occupants',members:'audit_target_members',people:'audit_target_people',rooms:'audit_target_rooms',
 reservations:'audit_target_reservations',cards:'audit_target_cards',tasks:'audit_target_tasks',commands:'audit_target_commands',preparations:'audit_target_preparations',intents:'audit_target_intents',exports:'audit_target_exports',
};
/** Relationships stay SQL subqueries: forced CTE inlining duplicates relation plans and costs heavy JIT even on small histories. */
function targetRelations(target: Target) {
 return sql`with
 audit_target_occupants as (
  select o.id,o.room_stay_id,o.member_id,o.person_id,o.room_id,o.reservation_id,o.actual_check_in_at,o.actual_check_out_at
  from room_stay_occupant o where ${target.type==='person'?sql`o.person_id`:target.type==='room'?sql`o.room_id`:sql`o.reservation_id`}=${target.id}::uuid
 ),
 audit_target_stays as (
  select s.id,s.room_id,s.reservation_id from room_stay s where ${target.type==='person'
   ?sql`exists(select 1 from audit_target_occupants o where o.room_stay_id=s.id)`
   :target.type==='room'?sql`s.room_id=${target.id}::uuid`:sql`s.reservation_id=${target.id}::uuid`}
 ),
 audit_target_members as (
  select m.id,m.person_id,m.reservation_id from reservation_member m where ${target.type==='room'
   ?sql`exists(select 1 from audit_target_occupants o where o.member_id=m.id)`
   :target.type==='person'?sql`m.person_id=${target.id}::uuid`:sql`m.reservation_id=${target.id}::uuid`}
 ),
 audit_target_people as (${target.type==='person'?sql`select ${target.id}::uuid as id`:sql`select distinct person_id as id from audit_target_members`}),
 audit_target_rooms as (${target.type==='room'?sql`select ${target.id}::uuid as id`:sql`select distinct room_id as id from audit_target_stays`}),
 audit_target_reservations as (${target.type==='reservation'?sql`select ${target.id}::uuid as id`:sql`select reservation_id as id from audit_target_stays union select reservation_id from audit_target_members`}),
 audit_target_cards as (
  select c.id from key_card c where exists(select 1 from audit_target_stays s where s.id=c.room_stay_id)
 ),
 audit_target_tasks as (
  select t.id from task t where ${target.type==='room'?sql`t.room_id=${target.id}::uuid`
   :sql`exists(select 1 from task_source ts where ts.task_id=t.id and ${target.type==='person'
    ?sql`exists(select 1 from audit_target_occupants o where o.id=ts.occupant_id)`
    :sql`exists(select 1 from audit_target_stays s where s.id=ts.room_stay_id)`})`}
 ),
 audit_target_preparations as (
  select p.id from device_move_preparation p where ${target.type==='room'
   ?sql`(p.source_room_id=${target.id}::uuid or p.target_room_id=${target.id}::uuid)`
   :target.type==='reservation'?sql`p.reservation_id=${target.id}::uuid`
   :sql`exists(select 1 from audit_target_stays s where s.id=p.target_stay_id) or exists(
    select 1 from audit_target_occupants o where o.room_stay_id=p.source_stay_id and
     ((p.move->>'scope'='PEOPLE' and (p.move->'occupantIds') ? o.id::text) or
      (p.move->>'scope'='ROOM' and o.actual_check_in_at<=p.created_at and (o.actual_check_out_at is null or o.actual_check_out_at>=p.created_at))))`}
 ),
 audit_target_intents as (
  select i.id,i.command_id from room_checkout_intent i where ${target.type==='room'?sql`i.room_id=${target.id}::uuid`
   :sql`exists(select 1 from audit_target_stays s where s.id=any(i.departing_stay_ids)) or exists(
    select 1 from jsonb_array_elements(case when jsonb_typeof(i.execution_snapshot->'cards')='array' then i.execution_snapshot->'cards' else '[]'::jsonb end) c
     join audit_target_cards k on k.id::text=c->>'id')`}
 ),
 audit_target_primary_commands as (
  select d.id from device_command d where ${target.type==='room'?sql`d.room_id=${target.id}::uuid`
   :sql`exists(select 1 from audit_target_stays s where s.id=d.room_stay_id)`}
   or exists(select 1 from device_move_command mc join audit_target_preparations p on p.id=mc.preparation_id where mc.command_id=d.id)
   or exists(select 1 from audit_target_intents i where i.command_id=d.id)
 ),
 audit_target_commands as (
  select id from audit_target_primary_commands union
  select r.read_command_id from device_command_read_reconciliation r join audit_target_primary_commands d on d.id=r.command_id
 ),
 audit_target_exports as (
  select e.entity_id as id from audit_event e where e.entity_type='personal_export' and e.action='people.export'
   and ${target.type==='person'?sql`jsonb_typeof(e.before_after->'personIds')='array' and (e.before_after->'personIds') ? ${target.id}`:sql`false`}
 )`;
}
const stayLists=['stayIds','affectedStayIds','createdStayIds','replacedStayIds','restoredStayIds','addedStayIds','removedStayIds'];
const occupantLists=['occupantIds','affectedOccupantIds','restoredOccupantIds'];
const memberLists=['memberIds','removedMemberIds','cancelledMemberIds'];
function scalar(fields: string[], relation: ScopeKey) {
 return sql<boolean>`exists(select 1 from jsonb_each(case when jsonb_typeof(a.before_after)='object' then a.before_after else '{}'::jsonb end) d
  join ${sql.table(relationNames[relation])} r on r.id::text=d.value #>> '{}' where d.key=any(${fields}::text[]))`;
}
function lists(fields: string[], relation: ScopeKey) {
 return sql<boolean>`exists(select 1 from jsonb_each(case when jsonb_typeof(a.before_after)='object' then a.before_after else '{}'::jsonb end) d
  join ${sql.table(relationNames[relation])} r on d.value ? r.id::text where d.key=any(${fields}::text[]) and jsonb_typeof(d.value)='array')`;
}
function entityIn(relation: ScopeKey) {
 return sql<boolean>`exists(select 1 from ${sql.table(relationNames[relation])} r where r.id::text=a.entity_id)`;
}
function relationPredicate(target: Target) {
 const selectedPerson=sql<boolean>`${scalar(['memberId'],'members')} or ${lists(memberLists,'members')} or ${scalar(['occupantId'],'occupants')} or ${lists(occupantLists,'occupants')}`;
 const stay=sql<boolean>`${scalar(['stayId','roomStayId','sourceStayId','targetStayId'],'stays')} or ${lists(stayLists,'stays')}`;
 // Partial room operations identify actual people explicitly. A roommate's affected stay is not this person's operation.
 const personStayActions=['reservation.allocated','reservation.updated','reservation.team-roster.updated','reservation.cards.recorded','reservation.card.printed-number','reservation.card.returned','reservation.card.revoked','reservation.card.lost'];
 const reservation=target.type==='person'
  ?sql<boolean>`(${selectedPerson}) or (a.action=any(${personStayActions}::text[]) and (${stay})) or ${scalar(['cardId','keyCardId'],'cards')}`
  :sql<boolean>`(${stay}) or ${scalar(['occupantId'],'occupants')} or ${lists(occupantLists,'occupants')} or ${scalar(['cardId','keyCardId'],'cards')}`;
 return sql<boolean>`(a.entity_type='reservation' and ${entityIn('reservations')} and (${reservation}))
  or (a.entity_type='room_stay' and ${entityIn('stays')} and ${target.type==='person'
   ?sql`(a.before_after->>'subjectId' is null or a.before_after->>'subjectId'=a.entity_id or exists(select 1 from audit_target_occupants o where o.id::text=a.before_after->>'subjectId'))`:sql`true`})
  or (a.entity_type='card_batch' and ${target.type==='room'?lists(['roomIds'],'rooms'):target.type==='reservation'?stay:sql`false`})
  or (a.entity_type='task' and ${entityIn('tasks')})
  or (a.entity_type='room_closure' and ${target.type==='room'?sql`exists(select 1 from room_closure c where c.id::text=a.entity_id and c.room_id=${target.id}::uuid)`:sql`false`})
  or (a.entity_type='device_command' and ${entityIn('commands')})
  or (a.entity_type='device_move_preparation' and ${entityIn('preparations')})
  or (a.entity_type='room_checkout_intent' and ${entityIn('intents')})
  or (a.entity_type='personal_export' and ${entityIn('exports')})`;
}
async function pageScope(db: Db,target: Target,details: JsonValue[]): Promise<Scope> {
 const candidates=new Set<string>();
 function visit(value: JsonValue): void {
  if(typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value))candidates.add(value);
  else if(Array.isArray(value))value.forEach(visit);
  else if(value&&typeof value==='object')Object.values(value).forEach(visit);
 }
 details.forEach(value=>visit(projectAuditDetails(value)));
 const scope: Scope={target,stays:[],occupants:[],members:[],people:[],rooms:[],reservations:[],cards:[],tasks:[],commands:[],preparations:[],intents:[],exports:[]};
 if(candidates.size===0)return scope;
 const query=sql.join((Object.keys(relationNames) as ScopeKey[]).map(key=>sql`select ${key}::text as kind,id::text as id from ${sql.table(relationNames[key])} where id::text=any(${[...candidates]}::text[])`),sql` union all `);
 const rows=await sql<{kind:ScopeKey;id:string}>`${targetRelations(target)} ${query}`.execute(db);
 for(const row of rows.rows)scope[row.kind].push(row.id);
 return scope;
}
function relatedDetails(input: JsonValue, scope: Scope): JsonValue {
 const fields: Record<string,readonly string[]> = {
  memberId:scope.members,memberIds:scope.members,removedMemberIds:scope.members,cancelledMemberIds:scope.members,
  personId:scope.people,personIds:scope.people,occupantId:scope.occupants,occupantIds:scope.occupants,affectedOccupantIds:scope.occupants,restoredOccupantIds:scope.occupants,
  stayId:scope.stays,roomStayId:scope.stays,sourceStayId:scope.stays,targetStayId:scope.stays,
  ...Object.fromEntries(stayLists.map(key=>[key,scope.stays])),roomId:scope.rooms,roomIds:scope.rooms,confirmedRoomIds:scope.rooms,sourceRoomId:scope.rooms,targetRoomId:scope.rooms,
  reservationId:scope.reservations,cardId:scope.cards,keyCardId:scope.cards,cardIds:scope.cards,taskId:scope.tasks,
  commandId:scope.commands,readCommandId:scope.commands,preparationId:scope.preparations,intentId:scope.intents,
  subjectId:[...scope.occupants,...scope.stays],
 };
 const safe = new Set(['version','beforeVersion','expectedVersion','settingsVersion','operationId','eventId','reasonEventId','cancellationEventId','type','kind','issueKind','status','state','mode','businessState','outcome','errorCode','code','source','dateChanged','beforeDuring','afterDuring','during','from','to','occurredAt','businessDate','actualCheckInAt','actualCheckOutAt','before','after','current']);
 for (const key of ['cardCount','returnedCount','markedDisabledInLock','needsReview','manualFallback','confirmRoomCardsCleared']) safe.add(key);
 function filter(value: JsonValue): JsonValue {
  if(value===null||typeof value!=='object'||Array.isArray(value))return {};
  const result:Record<string,JsonValue>={};
  for(const [key,item] of Object.entries(value)) {
   if(Object.hasOwn(fields,key)){const allowed=fields[key]!;if(typeof item==='string'&&allowed.includes(item))result[key]=item;else if(Array.isArray(item))result[key]=item.filter((id):id is string=>typeof id==='string'&&allowed.includes(id));}
   else if(safe.has(key))result[key]=item!==null&&typeof item==='object'&&!Array.isArray(item)?filter(item):item;
  }
  return result;
 }
 return projectAuditDetails(filter(input));
}
export async function readAuditHistory(db: Kysely<Database>, entityType: string, id: string, after?: string) {
 return db.transaction().setIsolationLevel('repeatable read').execute(async tx=>{
  const target=['room','person','reservation'].includes(entityType)?{type:entityType as Target['type'],id}:null;
  const relations=target?targetRelations(target):sql``;
  const predicate=sql<boolean>`((a.entity_type=${entityType} and a.entity_id=${id}) ${target?sql`or (${relationPredicate(target)})`:sql``})`;
  if(after){
   const cursor=await sql<{id:string}>`${relations} select a.id from audit_event a where a.id=${after}::uuid and ${predicate}`.execute(tx);
   if(!cursor.rows[0])throw new ApiFailure(400,'VALIDATION_ERROR');
  }
  // SQL tuple comparison preserves microseconds and same-time UUID ties, including related events.
  const rows=(await sql<Selectable<Database['audit_event']>>`${relations} select a.* from audit_event a where ${predicate}
   ${after?sql`and (a.recorded_at,a.id)>(select e.recorded_at,e.id from audit_event e where e.id=${after}::uuid)`:sql``}
   order by a.recorded_at,a.id limit 101`.execute(tx)).rows,page=rows.slice(0,100);
  const scope=target?await pageScope(tx,target,page.map(event=>event.before_after)):null;
  return {events:redactSensitive(page.map(event=>({...event,before_after:scope&&(event.entity_type!==entityType||event.entity_id!==id)?relatedDetails(event.before_after,scope):projectAuditDetails(event.before_after)}))),nextCursor:rows.length>100?page.at(-1)!.id:null};
 });
}
