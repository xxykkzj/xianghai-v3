import { blacklistNameKey, blacklistPhoneKey } from './blacklist-match-keys.js';
import { readLegacyRoomDemands } from './legacy-demands.js';
import { safeReleaseReason } from './reservation-reason-view.js';
import { teamMetadata } from './team-categories.js';
import { sql } from 'kysely';
import { ReservationResponseSchema, ReservationsResponseSchema, type ProtectedDocument, type ReservationWarning, BlacklistMatchIdentitySchema, DateRangeSchema } from '@hms/contracts';
import { findRosterOverlapWarnings, redactSensitiveText, isStayCardReady, completedAllocationMemberIds, type AllocationCompletionFact } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { dateInterval, type ReservationDatabase } from './reservation-common.js';
type CompletionRow={id:string;member_id:string;active:boolean;release_kind:string|null;previous_occupant_id:string|null;original_during:string|null};
export async function completionFacts(db:ReservationDatabase,occupants:readonly CompletionRow[]):Promise<AllocationCompletionFact[]>{
  const ids=occupants.map(o=>o.id);
  const events=ids.length?await db.selectFrom('stay_event').select(['occupant_id','type','details']).where('occupant_id','in',ids).where('type','in',['CHECKED_OUT','MOVED','NO_SHOW_APPLIED']).orderBy('recorded_at','desc').orderBy('id','desc').execute():[];
  return occupants.map(o=>{
    const type=o.release_kind==='NO_SHOW'?'NO_SHOW_APPLIED':o.release_kind;
    const details=events.find(e=>e.occupant_id===o.id&&e.type===type)?.details;
    const parsed=DateRangeSchema.safeParse(details&&typeof details==='object'&&!Array.isArray(details)?details['plannedDuring']:undefined);
    return {id:o.id,memberId:o.member_id,active:o.active,releaseKind:o.release_kind,previousOccupantId:o.previous_occupant_id,originalDuring:o.original_during?dateInterval(o.original_during):null,closedPlannedDuring:parsed.success?parsed.data:null};
  });
}
const noDocument: ProtectedDocument = { protected: false, type: null, masked: null };
export async function memberFacts(db: ReservationDatabase, reservationId: string) {
  return db.selectFrom('reservation_member').innerJoin('person','person.id','reservation_member.person_id').selectAll('reservation_member').select('person.version as current_person_version').where('reservation_id', '=', reservationId).orderBy('reservation_member.created_at').orderBy('reservation_member.id').execute();
}
export async function stayFacts(db: ReservationDatabase, reservationId: string) {
  const stays = await db.selectFrom('room_stay').innerJoin('room', 'room.id', 'room_stay.room_id').selectAll('room_stay').select('room.number as room_number').where('room_stay.reservation_id', '=', reservationId).orderBy('room_stay.created_at').orderBy('room_stay.id').execute();
  const ids = stays.map((s) => s.id);
  const [occupants, beds] = ids.length ? await Promise.all([
    db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id', 'in', ids).orderBy('id').execute(),
    db.selectFrom('bed_hold').selectAll().where('room_stay_id', 'in', ids).orderBy('bed_id').execute(),
  ]) : [[], []];
  return { stays, occupants, beds };
}
export async function blacklistMatches(db: ReservationDatabase, members: readonly {id:string;person_id:string;name_snapshot:string;phone_snapshot:string|null;document_hmac_snapshot?:string|null}[]) {
 type Row={member_id:string;id:string;version:number;kind:'EXACT'|'POSSIBLE';reason:string;match_count:number};
 // Count every match in SQL, but return at most 100 rows per person. Never present a partial set as a valid clearance snapshot.
 const rows=members.length?(await sql<Row>`with member_input as (
 select * from jsonb_to_recordset(${JSON.stringify(members.map(m=>({member_id:m.id,person_id:m.person_id,name:m.name_snapshot,phone:m.phone_snapshot,document_hmac:m.document_hmac_snapshot??null})))}::jsonb) as m(member_id uuid,person_id uuid,name text,phone text,document_hmac text)
 ), member_keys as materialized (
 select m.*, ${blacklistNameKey(sql<string|null>`m.name`)} name_key, ${blacklistPhoneKey(sql<string|null>`m.phone`)} phone_key from member_input m
 ), entry_keys as materialized (
 select b.id,b.version,b.reason,b.number_hmac,${blacklistNameKey(sql<string|null>`b.name`)} name_key,${blacklistPhoneKey(sql<string|null>`b.phone`)} phone_key from blacklist_entry b where b.active
 ), ranked as (
 select m.member_id,b.id,b.version,b.reason,
 case when (b.number_hmac is not null and (b.number_hmac=i.number_hmac or b.number_hmac=m.document_hmac)) or (b.name_key=m.name_key and b.phone_key=m.phone_key) then 'EXACT' else 'POSSIBLE' end as kind,
 (count(*) over(partition by m.member_id))::integer as match_count,row_number() over(partition by m.member_id order by b.id) as row_n
 from member_keys m left join person_identity i on i.person_id=m.person_id
 join entry_keys b on (b.name_key=m.name_key or (b.number_hmac is not null and (b.number_hmac=i.number_hmac or b.number_hmac=m.document_hmac)))
 ) select member_id,id,version,kind,reason,match_count from ranked where row_n<=100 order by member_id,id`.execute(db)).rows:[];
 const byMember=new Map<string,Row[]>();for(const row of rows){const group=byMember.get(row.member_id)??[];group.push(row);byMember.set(row.member_id,group);}
 return new Map(members.map(member=>{const found=byMember.get(member.id)??[];const count=found[0]?.match_count??0;return [member.id,{matches:found.map(({id,version,kind,reason})=>({id,version,kind,reason:redactSensitiveText(reason)})),count,complete:count<=100}] as const;}));
}

type MatchIdentity={id:string;version:number;kind:'EXACT'|'POSSIBLE'};
export function matchingSnapshot(matches:readonly MatchIdentity[]){return matches.map(({id,version,kind})=>({id,version,kind})).sort((a,b)=>a.id.localeCompare(b.id));}
export function isBlacklistCleared(member:{blacklist_override_by:string|null;blacklist_override_matches:unknown;blacklist_override_person_version:number|null}, matches:readonly MatchIdentity[],personVersion:number) {
 const snapshot=BlacklistMatchIdentitySchema.array().safeParse(member.blacklist_override_matches);
 return matches.length>0 && member.blacklist_override_by!==null && member.blacklist_override_person_version===personVersion && snapshot.success && JSON.stringify(matchingSnapshot(matches))===JSON.stringify(matchingSnapshot(snapshot.data));
}

async function approvalReferences(db: ReservationDatabase, ids: string[]) {
  const rows = ids.length ? await db.selectFrom('approval_inbox').select(['id','reservation_id','instance_id','source_state','revoked_at','approval_link']).where('reservation_id', 'in', ids).execute() : [];
  return new Map(rows.map(row => [row.reservation_id!, { inboxId: row.id, instanceReference: redactSensitiveText(row.instance_id),
    sourceState: row.source_state, revokedAt: row.revoked_at?.toISOString() ?? null, approvalLink: row.approval_link }] as const));
}
export async function reservationView(db: ReservationDatabase, reservationId: string) {
  const reservation = await db.selectFrom('reservation').selectAll().where('id', '=', reservationId).executeTakeFirst();
  if (!reservation) throw new ApiFailure(404, 'NOT_FOUND');
  const [historicalMembers, { stays, occupants, beds }] = await Promise.all([memberFacts(db, reservationId), stayFacts(db, reservationId)]);
  const members = historicalMembers.filter((m) => m.status !== 'REMOVED');
  const matches = await blacklistMatches(db, members);
  const personIds = [...new Set(members.map((m) => m.person_id))];
  const roster = personIds.length ? await db.selectFrom('reservation_member as m').innerJoin('reservation as r', 'r.id', 'm.reservation_id').select(['m.person_id', 'm.reservation_id', 'm.during', 'r.reference', 'r.mode']).where('m.person_id', 'in', personIds).where('m.status', '=', 'ACTIVE').where('r.status', '!=', 'CANCELLED').where('m.reservation_id', '!=', reservationId).execute() : [];
  const acknowledged = await db.selectFrom('reservation_event').select('details').where('reservation_id', '=', reservationId).where('type', '=', 'WARNINGS_ACKNOWLEDGED').execute();
  const acknowledgedIds = acknowledged.flatMap((event) => { const data = event.details; return data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data['warningIds']) ? data['warningIds'].filter((id): id is string => typeof id === 'string') : []; });
  const domainMembers = members.map((m) => ({ id: m.id, personId: m.person_id, gender: m.gender_snapshot, status: m.status, during: dateInterval(m.during) }));
  const warnings: ReservationWarning[] = findRosterOverlapWarnings({ reservation: { id: reservation.id, mode: reservation.mode, status: reservation.status, during: dateInterval(reservation.during) }, members: domainMembers }, roster.map((r) => ({ personId: r.person_id, reservationId: r.reservation_id, reservationReference: r.reference, mode: r.mode, during: dateInterval(r.during) })), acknowledgedIds);
  const names = [...new Set(members.map((m) => m.name_snapshot))];
  const phones = [...new Set(members.flatMap((m) => m.phone_snapshot ? [m.phone_snapshot] : []))];
  const possiblePeople = names.length || phones.length ? await db.selectFrom('person').select(['id', 'name', 'phone']).where((eb) => eb.or([...(names.length ? [eb('name', 'in', names)] : []), ...(phones.length ? [eb('phone', 'in', phones)] : [])])).where('archived_at', 'is', null).orderBy('id').execute() : [];
  for (const member of members) {
    const possible = possiblePeople.find((p) => p.id !== member.person_id && (p.name === member.name_snapshot || (member.phone_snapshot !== null && member.phone_snapshot !== '' && p.phone === member.phone_snapshot)));
    if (possible) { const id = `duplicate:${member.id}:${possible.id}`; warnings.push({ id, kind: 'POSSIBLE_DUPLICATE', memberId: member.id, personId: possible.id, reservationId: null, reservationReference: null, during: null, message: '有姓名或联系电话相同的客档，请核对；系统未自动合并。', acknowledged: acknowledgedIds.includes(id) }); }
  }
  const stayIds=stays.map(s=>s.id);const roomIds=[...new Set(stays.map(s=>s.room_id))];
  const [cardRows,keyModes,settings]=await Promise.all([
    stayIds.length?db.selectFrom('key_card').selectAll().select([sql<Date>`lower(valid)`.as('valid_from'),sql<Date>`upper(valid)`.as('valid_until')]).where('room_stay_id','in',stayIds).execute():[],
    roomIds.length?db.selectFrom('room as room').innerJoin('building as b','b.id','room.building_id').select(['room.id','b.key_mode']).where('room.id','in',roomIds).execute():[],
    db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton','=',true).executeTakeFirstOrThrow(),
  ]);
  const cardFacts=cardRows.map(c=>({stayId:c.room_stay_id,state:c.state,source:c.source,validFrom:c.valid_from.toISOString(),validUntil:c.valid_until.toISOString()}));
  const now=new Date();
  const completed = completedAllocationMemberIds(members.map(m=>({id:m.id,during:dateInterval(m.during)})),await completionFacts(db,occupants));
  const assigned = new Set([...occupants.filter(o=>o.active).map(o=>o.member_id),...completed]);
  return ReservationResponseSchema.parse({ reservation: {
    migrationRoomDemands: await readLegacyRoomDemands(db, reservationId),
    approval: (await approvalReferences(db, [reservationId])).get(reservationId) ?? null, team: await teamMetadata(db, reservationId), id: reservation.id, reference: reservation.reference, source: reservation.source, mode: reservation.mode, during: dateInterval(reservation.during), status: reservation.status,
    contact: reservation.contact, referrer: reservation.referrer, remarks: reservation.remarks, version: reservation.version, lastCancellationEventId: reservation.last_cancellation_event_id,
    members: members.map((m) => { const assessment=matches.get(m.id)!;const matched=assessment.matches; return { id: m.id, personId: m.person_id, name: m.name_snapshot, gender: m.gender_snapshot, phone: m.phone_snapshot,
      document: m.document_type_snapshot !== null && m.document_masked_snapshot !== null ? { protected: true, type: m.document_type_snapshot, masked: m.document_masked_snapshot } : noDocument,
      status: m.status, blacklistMatches: matched, blacklistMatchCount:assessment.count,blacklistMatchesComplete:assessment.complete,blacklistPersonVersion:m.current_person_version,blacklistClearanceRequirement:assessment.count?(!assessment.complete||matched.some(x=>x.kind==='EXACT')?'ADMIN':'STAFF'):'NONE',blacklistCleared:assessment.complete&&isBlacklistCleared(m,matched,m.current_person_version) }; }),
    stays: stays.map((s) => ({ id: s.id, version: s.version, roomId: s.room_id, roomNumber: s.room_number, during: s.during === 'empty' ? { from: s.empty_on!, to: s.empty_on! } : dateInterval(s.during), status: s.status,
      allocationMode: s.exclusive ? 'EXCLUSIVE' : 'SHARED', gender: s.gender_key, memberIds: occupants.filter((o) => o.room_stay_id === s.id).map((o) => o.member_id),
      bedAssignments: occupants.filter((o) => o.room_stay_id === s.id).map((o) => ({ memberId: o.member_id, personId: o.person_id, bedId: o.bed_id })), heldBedIds: [...new Set(beds.filter((b) => b.room_stay_id === s.id && (!s.active || b.active)).map((b) => b.bed_id))],
      actualCheckInAt: s.actual_check_in_at?.toISOString() ?? null, actualCheckOutAt: s.actual_check_out_at?.toISOString() ?? null, cancellationEventId: s.cancellation_event_id,
      cardSafety:{keyMode:keyModes.find(r=>r.id===s.room_id)!.key_mode,ready:s.active&&isStayCardReady({id:s.id,during:dateInterval(s.during)},keyModes.find(r=>r.id===s.room_id)!.key_mode,cardFacts,settings.card_expiry_local_time?.slice(0,5)??null,now),outstandingCardIds:cardRows.filter(c=>c.room_stay_id===s.id&&['ISSUED','LOST'].includes(c.state)).map(c=>c.id),pendingReturnCardIds:cardRows.filter(c=>c.room_stay_id===s.id&&['ISSUED','LOST'].includes(c.state)&&c.return_required_at!==null).map(c=>c.id)},
      originalDuring: s.original_during ? dateInterval(s.original_during) : null, emptyOn: s.empty_on,
      previousStayId: s.previous_stay_id, nextStayIds: stays.filter(next => next.previous_stay_id === s.id).map(next => next.id), capacityRetained: s.capacity_retained,
      occupants: occupants.filter(o => o.room_stay_id === s.id).map(o => ({id:o.id,version:o.version,memberId:o.member_id,personId:o.person_id,bedId:o.bed_id,
        during:o.during==='empty'?{from:o.empty_on!,to:o.empty_on!}:dateInterval(o.during),originalDuring:o.original_during?dateInterval(o.original_during):null,emptyOn:o.empty_on,
        status:o.active?(o.actual_check_in_at!==null&&o.actual_check_out_at===null?'IN_HOUSE':'RESERVED'):(o.release_kind??s.release_kind??'REPLACED'),active:o.active,
        actualCheckInAt:o.actual_check_in_at?.toISOString()??null,actualCheckOutAt:o.actual_check_out_at?.toISOString()??null,releaseKind:o.release_kind,releaseReason:safeReleaseReason(o.release_reason),previousOccupantId:o.previous_occupant_id})) })),
    unassignedMemberIds: reservation.mode === 'PERSON' ? members.filter((m) => m.status === 'ACTIVE' && !assigned.has(m.id)).map((m) => m.id) : [], warnings,
  } });
}
export async function reservationList(db: ReservationDatabase, after?: string) {
  const rows = await db.selectFrom('reservation').selectAll().where('id', '>', after ?? '00000000-0000-0000-0000-000000000000').orderBy('id').limit(201).execute();
  const page=rows.slice(0,200),ids=page.map(r=>r.id);
  const [members,occupants]=ids.length?await Promise.all([
    db.selectFrom('reservation_member').select(['id','reservation_id','during','status']).where('reservation_id','in',ids).execute(),
    db.selectFrom('room_stay_occupant').select(['id','reservation_id','member_id','active','release_kind','previous_occupant_id','original_during']).where('reservation_id','in',ids).execute(),
  ]):[[],[]];
  const approvals=await approvalReferences(db,ids);
  const teams=ids.length?await db.selectFrom('team').selectAll().where('reservation_id','in',ids).execute():[];
  const completed=completedAllocationMemberIds(members.map(m=>({id:m.id,during:dateInterval(m.during)})),await completionFacts(db,occupants));
  const assigned=new Set([...occupants.filter(o=>o.active).map(o=>o.member_id),...completed]);
  return ReservationsResponseSchema.parse({ reservations: page.map((r) => {const active=members.filter(m=>m.reservation_id===r.id&&m.status==='ACTIVE');const team=teams.find(t=>t.reservation_id===r.id);return { approval:approvals.get(r.id)??null, team:team?{id:team.id,name:team.name,categoryId:team.category_id,categoryNameSnapshot:team.category_name_snapshot}:null, id: r.id, reference: r.reference, source: r.source, mode: r.mode, during: dateInterval(r.during), contact: r.contact, referrer: r.referrer, remarks: r.remarks, version: r.version, status: r.status, lastCancellationEventId: r.last_cancellation_event_id, memberCount: active.length, unassignedCount:r.mode==='ROOM_BLOCK'?0:active.filter(m=>!assigned.has(m.id)).length };}), nextCursor: rows.length > 200 ? rows[199]?.id : null });
}
