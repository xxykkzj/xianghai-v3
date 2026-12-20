import type { Runtime } from './runtime.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { ReservationResponseSchema } from '@hms/contracts';
import type { AcknowledgeWarningsSchema, AllocationPlacement, BlacklistClearanceSchema, CancelReservationSchema, MarkStayUnusedSchema, RestoreReservationSchema } from '@hms/contracts';
import { validateAllocation } from '@hms/domain';
import type { JsonValue } from '@hms/db';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { dateInterval, pgRange, type ReservationChange, type ReservationTransaction } from './reservation-common.js';
import { allocationContext, releaseStay } from './reservation-allocation.js';
import { lockReservation, requireCardsReturned } from './reservation-locks.js';
import { blacklistMatches, matchingSnapshot, memberFacts, reservationView } from './reservation-read.js';
import { lockStayContext, syncStayHolds } from './stay-common.js';
import { markUnusedStay } from './stay-operations.js';

const cancellationBatchSchema = z.object({
  reason: z.string(), stayIds: z.array(z.uuid()), memberIds: z.array(z.uuid()),
  occupantIds: z.array(z.uuid()), retainedStayIds: z.array(z.uuid()),
  retainedCapacityStayIds: z.array(z.uuid()).default([]), stayPeriods: z.array(z.object({ id: z.uuid(), during: z.string() })).default([]),
});
async function change(db: ReservationTransaction, id: string, audit: JsonValue, noop = false): Promise<ReservationChange> {
  return { status: 200, body: asJson(await reservationView(db, id)), entityType: 'reservation', entityId: id, audit,
    ...(noop ? { notify: false, recordAudit: false } : {}) };
}
async function event(db: ReservationTransaction, id: string, actorId: string, type: string, details: JsonValue) {
  const eventId = randomUUID();
  await db.insertInto('reservation_event').values({ id: eventId, reservation_id: id, actor_id: actorId, type, details }).execute();
  return eventId;
}
async function bumpVersion(db: ReservationTransaction, id: string) {
  await db.updateTable('reservation').set({ version: sql<number>`version+1`, updated_at: new Date() }).where('id', '=', id).execute();
}

/** Cancelling pending people never checks out actual people or edits completed history. */
export async function cancelReservation(db: ReservationTransaction, runtime: Pick<Runtime,'personalData'>, id: string, actorId: string, input: z.infer<typeof CancelReservationSchema>): Promise<ReservationChange> {
  const context = await lockStayContext(db, id, input.expectedVersion);
  const { reservation, stays, occupants, members } = context;
  const reserved = stays.filter((s) => s.status === 'RESERVED');
  const retained = stays.filter((s) => s.status === 'IN_HOUSE');
  const activeStayIds = new Set([...reserved, ...retained].map((s) => s.id));
  const pending = occupants.filter((o) => o.active && o.actual_check_in_at === null && activeStayIds.has(o.room_stay_id));
  const historicalMembers = new Set(occupants.filter((o) => o.actual_check_in_at !== null && o.release_kind !== 'UNUSED').map((o) => o.member_id));
  const cancelledMembers = members.filter((m) => m.status === 'ACTIVE' && !historicalMembers.has(m.id) && !(reservation.mode === 'ROOM_BLOCK' && retained.length));
  const affectedIds = [...new Set([...reserved.map((s) => s.id), ...pending.map((o) => o.room_stay_id)])].sort();
  if (reservation.status !== 'ACTIVE' && !affectedIds.length && !cancelledMembers.length) return change(db, id, {}, true);
  await requireCardsReturned(db, affectedIds);
  if(!runtime.personalData)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
  const eventId=randomUUID(),envelope=runtime.personalData.auditReasons.encrypt({reason:input.reason},{eventId,actorId});
  const details = { reason:'取消理由已加密，见本次取消事件', stayIds: reserved.map((s) => s.id), memberIds: cancelledMembers.map((m) => m.id),
    occupantIds: pending.map((o) => o.id), retainedStayIds: retained.map((s) => s.id), retainedCapacityStayIds: reserved.filter((s) => s.capacity_retained).map((s) => s.id),
    stayPeriods: stays.filter((s) => affectedIds.includes(s.id)).map((s) => ({ id: s.id, during: s.during })) };
  await db.insertInto('reservation_event').values({id:eventId,reservation_id:id,actor_id:actorId,type:'CANCELLED',details:{...details,reasonEventId:eventId,reasonProtected:asJson(envelope)}}).execute();
  for (const stay of reserved) await releaseStay(db, stay.id, 'CANCELLED', details.reason, actorId, eventId);
  for (const stay of retained) {
    const selected = pending.filter((o) => o.room_stay_id === stay.id); if (!selected.length) continue;
    await db.updateTable('room_stay_occupant').set({ active: false, release_kind: 'CANCELLED', release_reason: details.reason, version: sql<number>`version+1`, updated_at: new Date() }).where('id', 'in', selected.map((o) => o.id)).execute();
    for (const occupant of selected) await db.insertInto('stay_event').values({ id: randomUUID(), room_stay_id: stay.id, occupant_id: occupant.id, type: 'CANCELLED', actor_id: actorId, reservation_event_id: eventId, details: { reason: details.reason } }).execute();
    await db.updateTable('room_stay').set({ cancellation_event_id: eventId, version: sql<number>`version+1`, updated_at: new Date() }).where('id', '=', stay.id).execute();
    await syncStayHolds(db, stay.id);
  }
  if (cancelledMembers.length) await db.updateTable('reservation_member').set({ status: 'CANCELLED', cancellation_event_id: eventId, version: sql<number>`version+1`, updated_at: new Date() }).where('id', 'in', details.memberIds).execute();
  const status = retained.length ? 'PARTIALLY_CANCELLED' : 'CANCELLED';
  await db.updateTable('reservation').set({ status, last_cancellation_event_id: eventId, version: reservation.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  return {...await change(db, id, { ...details, cancellationEventId: eventId, status, version: reservation.version + 1 }),protectedReason:{eventId,envelope}};
}

/** Exact batch membership and release kind identify candidates, even beneath a still-IN_HOUSE parent. */
export async function restoreReservation(db: ReservationTransaction, id: string, actorId: string, input: z.infer<typeof RestoreReservationSchema>): Promise<ReservationChange> {
  const locked = await lockStayContext(db, id, input.expectedVersion); const { reservation } = locked;
  if (reservation.status === 'ACTIVE' || reservation.last_cancellation_event_id !== input.cancellationEventId) throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const cancelledEvent = await db.selectFrom('reservation_event').select('details').where('id', '=', input.cancellationEventId).where('reservation_id', '=', id).where('type', '=', 'CANCELLED').executeTakeFirst();
  const parsed = cancellationBatchSchema.safeParse(cancelledEvent?.details);
  if (!parsed.success) throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const batch = parsed.data;
  const eligible = new Map(locked.stays.filter((s) => ['CANCELLED', 'CHECKED_OUT', 'IN_HOUSE', 'RESERVED'].includes(s.status)
    && s.cancellation_event_id === input.cancellationEventId).map((s) => [s.id, s]));
  const occupants = locked.occupants.filter((o) => batch.occupantIds.includes(o.id) && !o.active && o.actual_check_in_at === null && (o.release_kind === 'CANCELLED' || (o.release_kind === null && eligible.get(o.room_stay_id)?.status === 'CANCELLED')) && eligible.has(o.room_stay_id));
  const ids = new Set([...occupants.map((o) => o.room_stay_id), ...batch.stayIds.filter((stayId) => eligible.has(stayId) && (reservation.mode === 'ROOM_BLOCK' || batch.retainedCapacityStayIds.includes(stayId)))]);
  const stays = [...eligible.values()].filter((s) => ids.has(s.id));
  const members = locked.members.filter((m) => batch.memberIds.includes(m.id) && m.status === 'CANCELLED' && m.cancellation_event_id === input.cancellationEventId);
  const memberIds = new Set(members.map((m) => m.id));
  const people = [...new Set([...members.map((m) => m.person_id), ...occupants.map((o) => o.person_id)])];
  if (people.length) {
    const rows = await db.selectFrom('person').select(['id', 'archived_at']).where('id', 'in', people).execute();
    if (rows.length !== people.length || rows.some((p) => p.archived_at !== null)) throw new ApiFailure(409, 'MEMBER_INVALID');
  }
  const context = await allocationContext(db, id, stays.map((s) => s.room_id));
  context.reservation.status = 'ACTIVE';
  context.members = context.members.map((m) => memberIds.has(m.id) ? { ...m, status: 'ACTIVE' } : m);
  const originalFacts = context.stays;
  context.stays = context.stays.filter((s) => !ids.has(s.id)); context.personHolds = context.personHolds.filter((h) => !ids.has(h.stayId));
  const targetPeriods = new Map(stays.map((s) => {
    const snapshot = batch.stayPeriods.find((old) => old.id === s.id)?.during ?? s.during;
    const original = dateInterval(snapshot);
    const current = s.active && s.during !== 'empty' ? dateInterval(s.during) : original;
    return [s.id, { from: original.from < current.from ? original.from : current.from, to: original.to > current.to ? original.to : current.to }];
  }));
  // Exclusive capacity spans the parent plan even when individual restored plans differ.
  for (const stay of stays.filter((s) => s.exclusive)) {
    const room = context.rooms.find((r) => r.id === stay.room_id), during = targetPeriods.get(stay.id)!;
    if (!room || room.archived || room.kind !== 'GUEST' || !room.bedIds.length) throw new ApiFailure(409, 'ROOM_NOT_AVAILABLE');
    if (room.genderPolicy !== 'ANY' && room.genderPolicy !== stay.gender_key) throw new ApiFailure(409, 'ALLOCATION_GENDER');
    const closure = room.closures.find((c) => c.during.from < during.to && during.from < c.during.to);
    if (closure) throw new ApiFailure(409, 'ALLOCATION_CLOSED', { roomId: stay.room_id, during: closure.during });
    const conflict = context.stays.find((s) => s.roomId === stay.room_id && s.during.from < during.to && during.from < s.during.to);
    if (conflict) throw new ApiFailure(409, 'ALLOCATION_CONFLICT', { roomId: stay.room_id, reservationId: conflict.reservationId, during: conflict.during });
    const restoringConflict = stays.find((other) => other.id !== stay.id && other.room_id === stay.room_id && targetPeriods.get(other.id)!.from < during.to && during.from < targetPeriods.get(other.id)!.to);
    if (restoringConflict) throw new ApiFailure(409, 'ALLOCATION_CONFLICT', { roomId: stay.room_id, reservationId: id, during: targetPeriods.get(restoringConflict.id)! });
    if (batch.retainedCapacityStayIds.includes(stay.id)) context.stays = [...context.stays, { id: stay.id, reservationId: id, reservationReference: reservation.reference, roomId: stay.room_id, during, status: 'RESERVED', allocationMode: 'EXCLUSIVE', gender: stay.gender_key, bedAssignments: [], heldBedIds: room.bedIds, hasUnreturnedCards: false, capacityRetained: true }];
  }
  const placements: AllocationPlacement[] = stays.filter((s) => !batch.retainedCapacityStayIds.includes(s.id)).flatMap((stay): AllocationPlacement[] => {
    const common = { clientId: stay.id, roomId: stay.room_id, roomVersion: context.rooms.find((r) => r.id === stay.room_id)?.version ?? 0, during: targetPeriods.get(stay.id)! };
    if (reservation.mode === 'ROOM_BLOCK') return [{ ...common, mode: 'ROOM_BLOCK', allocationMode: 'EXCLUSIVE', gender: stay.gender_key }];
    const selected = locked.occupants.filter((o) => o.room_stay_id === stay.id && (o.active || occupants.some((restored) => restored.id === o.id)));
    if (!selected.length) throw new ApiFailure(409, 'MEMBER_INVALID');
    if (selected.some((o) => context.members.find((m) => m.id === o.member_id)?.gender !== stay.gender_key)) throw new ApiFailure(409, 'ALLOCATION_GENDER');
    // Validate person and bed claims over each original plan; never silently extend a restored roommate.
    // The full-parent exclusive capacity was checked separately above and syncStayHolds preserves it.
    return selected.map((o) => ({ ...common, clientId: o.id, during: dateInterval(o.during), mode: 'PERSON', allocationMode: 'SHARED', memberIds: [o.member_id] }));
  });
  const validation = validateAllocation(context, placements);
  if (!validation.allowed) throw new ApiFailure(409, validation.issues[0]?.code ?? 'ALLOCATION_CONFLICT', { issues: validation.issues });
  for (const occupant of occupants) {
    const room = context.rooms.find((r) => r.id === occupant.room_id);
    if (!room?.bedIds.includes(occupant.bed_id)) throw new ApiFailure(409, 'ALLOCATION_CAPACITY', { roomId: occupant.room_id, memberId: occupant.member_id });
    const interval = dateInterval(occupant.during);
    const conflicting = originalFacts.find((s) => s.id !== occupant.room_stay_id && s.roomId === occupant.room_id && s.heldBedIds.includes(occupant.bed_id) && s.during.from < interval.to && interval.from < s.during.to);
    if (conflicting) throw new ApiFailure(409, 'ALLOCATION_CONFLICT', { roomId: occupant.room_id, reservationId: conflicting.reservationId, reservationReference: conflicting.reservationReference, during: conflicting.during });
  }
  if (members.length) await db.updateTable('reservation_member').set({ status: 'ACTIVE', cancellation_event_id: null, version: sql<number>`version+1`, updated_at: new Date() }).where('id', 'in', members.map((m) => m.id)).execute();
  await db.updateTable('reservation').set({ status: 'ACTIVE', version: reservation.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  const restoredEventId = await event(db, id, actorId, 'RESTORED', { cancellationEventId: input.cancellationEventId, stayIds: stays.map((s) => s.id), occupantIds: occupants.map((o) => o.id), memberIds: members.map((m) => m.id) });
  for (const stay of stays) {
    const restored = occupants.filter((o) => o.room_stay_id === stay.id);
    if (restored.length) await db.updateTable('room_stay_occupant').set({ active: true, release_kind: null, release_reason: null, version: sql<number>`version+1`, updated_at: new Date() }).where('id', 'in', restored.map((o) => o.id)).execute();
    const hasActual = locked.occupants.some((o) => o.room_stay_id === stay.id && o.active && o.actual_check_in_at !== null && o.actual_check_out_at === null);
    const retained = batch.retainedCapacityStayIds.includes(stay.id); let capacityEvent: string | null = null;
    if (retained) {
      capacityEvent = randomUUID(); await db.insertInto('stay_event').values({ id: capacityEvent, room_stay_id: stay.id, type: 'CAPACITY_RETAINED', actor_id: actorId, reservation_event_id: restoredEventId, details: { cancellationEventId: input.cancellationEventId } }).execute();
    }
    await db.updateTable('room_stay').set({ status: hasActual ? 'IN_HOUSE' : 'RESERVED', during: pgRange(targetPeriods.get(stay.id)!), empty_on: null,
      release_kind: null, release_reason: null, cancellation_event_id: null, capacity_retained: retained, capacity_retention_event_id: capacityEvent,
      actual_check_out_at: hasActual ? null : stay.actual_check_out_at, version: sql<number>`version+1`, updated_at: new Date() }).where('id', '=', stay.id).execute();
    await syncStayHolds(db, stay.id);
    await db.insertInto('stay_event').values({ id: randomUUID(), room_stay_id: stay.id, reservation_event_id: restoredEventId, type: 'RESTORED', actor_id: actorId, details: { cancellationEventId: input.cancellationEventId, occupantIds: restored.map((o) => o.id) } }).execute();
  }
  return change(db, id, { cancellationEventId: input.cancellationEventId, restoredStayIds: stays.map((s) => s.id), restoredOccupantIds: occupants.map((o) => o.id), memberIds: members.map(m=>m.id), version: reservation.version + 1 });
}

export async function markStayUnused(db: ReservationTransaction, id: string, stayId: string, actorId: string, input: z.input<typeof MarkStayUnusedSchema>): Promise<ReservationChange> {
  const result = await markUnusedStay(db, id, stayId, actorId, input);
  const body = ReservationResponseSchema.parse({ reservation: (result.body as { reservation: JsonValue }).reservation });
  return { ...result, body: asJson(body) };
}
export async function acknowledgeWarnings(db: ReservationTransaction, id: string, actorId: string, input: z.infer<typeof AcknowledgeWarningsSchema>): Promise<ReservationChange> {
  const reservation = await lockReservation(db, id, input.expectedVersion);
  const warnings = (await reservationView(db, id)).reservation.warnings;
  const current = new Set(warnings.map((warning) => warning.id));
  const warningIds = [...new Set(input.warningIds)].sort();
  if (!warningIds.length || warningIds.some((warningId) => !current.has(warningId))) throw new ApiFailure(409, 'VALIDATION_ERROR', { field: 'warningIds' });
  await event(db, id, actorId, 'WARNINGS_ACKNOWLEDGED', { warningIds });
  await bumpVersion(db, id);
  return change(db, id, { warningIds, version: reservation.version + 1 });
}
export async function clearBlacklist(db: ReservationTransaction, runtime: Pick<Runtime,'personalData'>, id: string, memberId: string, actorId: string, input: z.infer<typeof BlacklistClearanceSchema>): Promise<ReservationChange> {
  await lockBlacklistCatalog(db,'share');
  const reservation = await lockReservation(db, id, input.expectedVersion);
  await db.selectFrom('reservation_member').select('id').where('id', '=', memberId).where('reservation_id', '=', id).forUpdate().execute();
  const member = (await memberFacts(db, id)).find((m) => m.id === memberId);
  if (!member) throw new ApiFailure(404, 'NOT_FOUND');
  if (member.status !== 'ACTIVE') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const assessment=(await blacklistMatches(db,[member])).get(memberId)!;
  if(!assessment.complete)throw new ApiFailure(409,'BLACKLIST_CLEARANCE_REQUIRED',{matchCount:assessment.count,reason:'匹配记录超过展示上限，请管理员维护名单后重新核对。'});
  const matches=matchingSnapshot(assessment.matches);
  if(!matches.length)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT');
  if(member.current_person_version!==input.expectedPersonVersion)throw new ApiFailure(409,'STALE_VERSION',{field:'personVersion'});
  if(JSON.stringify(matches)!==JSON.stringify(matchingSnapshot(input.expectedMatches)))throw new ApiFailure(409,'STALE_VERSION',{field:'blacklistMatches'});
  const staff=await db.selectFrom('staff').select('status').where('id','=',actorId).executeTakeFirst();
  const roles=(await db.selectFrom('staff_role').select('role').where('staff_id','=',actorId).execute()).map(r=>r.role);
  if(staff?.status!=='ACTIVE'||(!roles.includes('ADMIN')&&(matches.some(m=>m.kind==='EXACT')||!roles.includes('FRONT_DESK'))))throw new ApiFailure(403,'FORBIDDEN');
  const matchIds=matches.map(m=>m.id);
  if(!runtime.personalData)throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
  const reasonEventId=randomUUID(),envelope=runtime.personalData.auditReasons.encrypt({reason:input.reason},{eventId:reasonEventId,actorId});
  const metadata={memberId,matchIds,matches,personVersion:member.current_person_version};
  await db.updateTable('reservation_member').set({ blacklist_override_by: actorId, blacklist_override_reason:`核对理由已加密，见放行事件${reasonEventId}`, blacklist_override_match_ids: matchIds, blacklist_override_matches:sql<JsonValue>`${JSON.stringify(matches)}::jsonb`,blacklist_override_person_version:member.current_person_version, version: sql<number>`version+1`, updated_at: new Date() }).where('id', '=', memberId).execute();
  await db.insertInto('reservation_event').values({id:reasonEventId,reservation_id:id,actor_id:actorId,type:'BLACKLIST_CLEARED',details:{...metadata,reasonEventId,reasonProtected:asJson(envelope)}}).execute();
  await bumpVersion(db, id);
  return {...await change(db, id, {...metadata,version:reservation.version+1}),protectedReason:{eventId:reasonEventId,envelope}};
}
