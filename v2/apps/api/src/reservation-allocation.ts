import { cancelPendingRoomCheckouts } from './room-checkout.js';
import { buildCardRiskSnapshot, requireCardRiskConfirmation } from './card-risk.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { validateAllocation, completedAllocationMemberIds, isUnchangedAllocation, generateAllocationProposal, type AllocationContext, redactSensitiveText } from '@hms/domain';
import type { CardRiskConfirmation, AllocationPlacement, AllocationRecommendation, AllocationPreviewResponse } from '@hms/contracts';
import { asJson } from './inventory-common.js';
import { ApiFailure } from './errors.js';
import { dateInterval, pgRange, type ReservationDatabase, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { completionFacts, memberFacts, reservationView } from './reservation-read.js';
import { lockReservation, requireCardsReturned } from './reservation-locks.js';
export async function allocationContext(db: ReservationDatabase, reservationId: string, selectedRoomIds?: readonly string[]): Promise<AllocationContext> {
  const reservation = await db.selectFrom('reservation').selectAll().where('id', '=', reservationId).executeTakeFirst();
  if (!reservation) throw new ApiFailure(404, 'NOT_FOUND');
  const members = await memberFacts(db, reservationId);
  let roomsQuery = db.selectFrom('room as r').leftJoin('room_type as t', 't.id', 'r.room_type_id').innerJoin('building as b', 'b.id', 'r.building_id').innerJoin('floor as f', 'f.id', 'r.floor_id')
    .selectAll('r').select(['t.gender_policy as type_gender', 't.archived_at as type_archived', 'b.archived_at as building_archived', 'f.archived_at as floor_archived']);
  if (selectedRoomIds) roomsQuery = roomsQuery.where('r.id', 'in', [...new Set(selectedRoomIds)]);
  else roomsQuery = roomsQuery.where('r.archived_at', 'is', null);
  const rooms = selectedRoomIds?.length === 0 ? [] : await roomsQuery.orderBy('r.number').orderBy('r.id').execute(); const roomIds = rooms.map((r) => r.id);
  const [beds, closures, stays] = roomIds.length ? await Promise.all([
    db.selectFrom('bed').select(['id', 'room_id']).where('room_id', 'in', roomIds).where('active', '=', true).orderBy('created_at').orderBy('id').execute(),
    db.selectFrom('room_closure').selectAll().where('room_id', 'in', roomIds).where('active', '=', true).execute(),
    db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id').selectAll('s').select('r.reference').where('s.active', '=', true)
      .where((eb) => eb.or([eb('s.room_id', 'in', roomIds), eb('s.reservation_id', '=', reservationId)])).execute(),
  ]) : [[], [], await db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id').selectAll('s').select('r.reference').where('s.active', '=', true).where('s.reservation_id', '=', reservationId).execute()];
  const stayIds = stays.map((s) => s.id); const personIds = [...new Set(members.map((m) => m.person_id))];
  const [occupants, holds, cards, personHolds, history] = await Promise.all([
    stayIds.length ? db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id', 'in', stayIds).where('active', '=', true).execute() : [],
    stayIds.length ? db.selectFrom('bed_hold').selectAll().where('room_stay_id', 'in', stayIds).where('active', '=', true).execute() : [],
    stayIds.length ? db.selectFrom('key_card').select(['room_stay_id']).where('room_stay_id', 'in', stayIds).where('state', 'in', ['ISSUED', 'LOST']).execute() : [],
    personIds.length ? db.selectFrom('person_hold as h').innerJoin('room_stay_occupant as o', 'o.id', 'h.occupant_id').innerJoin('reservation as r', 'r.id', 'o.reservation_id').select(['h.person_id', 'h.during', 'o.member_id', 'o.room_stay_id', 'o.reservation_id', 'r.reference']).where('h.person_id', 'in', personIds).where('h.active', '=', true).execute() : [],
    db.selectFrom('room_stay_occupant').select(['id', 'member_id', 'active', 'release_kind', 'previous_occupant_id', 'original_during']).where('reservation_id', '=', reservationId).execute(),
  ]);
  const completed = new Set(completedAllocationMemberIds(members.map((m) => ({ id: m.id, during: dateInterval(m.during) })), await completionFacts(db, history)));
  return { reservation: { id: reservation.id, mode: reservation.mode, status: reservation.status, during: dateInterval(reservation.during) },
    members: members.map((m) => ({ id: m.id, personId: m.person_id, gender: m.gender_snapshot, status: m.status, during: dateInterval(m.during), completed: completed.has(m.id) })),
    rooms: rooms.map((r) => ({ id: r.id, version: r.version, number: r.number, kind: r.kind, genderPolicy: r.gender_policy ?? r.type_gender ?? 'ANY', bedIds: beds.filter((b) => b.room_id === r.id).map((b) => b.id), roomTypeId: r.room_type_id, tags: r.tags,
      archived: r.archived_at !== null || r.type_archived !== null || r.building_archived !== null || r.floor_archived !== null, closures: closures.filter((c) => c.room_id === r.id).map((c) => ({ during: dateInterval(c.during), reason: c.reason })) })),
    stays: stays.map((s) => ({ id: s.id, reservationId: s.reservation_id, reservationReference: s.reference, roomId: s.room_id, during: dateInterval(s.during), status: s.status as 'RESERVED' | 'IN_HOUSE', allocationMode: s.exclusive ? 'EXCLUSIVE' : 'SHARED', gender: s.gender_key,
      bedAssignments: occupants.filter((o) => o.room_stay_id === s.id).map((o) => ({ memberId: o.member_id, personId: o.person_id, bedId: o.bed_id })), heldBedIds: holds.filter((h) => h.room_stay_id === s.id).map((h) => h.bed_id), hasUnreturnedCards: cards.some((c) => c.room_stay_id === s.id), capacityRetained: s.capacity_retained })),
    personHolds: personHolds.map((h) => ({ personId: h.person_id, memberId: h.member_id, stayId: h.room_stay_id, reservationId: h.reservation_id, reservationReference: h.reference, during: dateInterval(h.during) })),
  };
}
export async function allocationPreview(db: ReservationDatabase, id: string, placements: AllocationPlacement[]): Promise<AllocationPreviewResponse> {
  const context = await allocationContext(db, id, placements.map((p) => p.roomId)), result = validateAllocation(context, placements);
  const reservation = (await reservationView(db, id)).reservation; result.warnings = reservation.warnings;
  if (result.allowed) result.cardRisk = await buildCardRiskSnapshot(db, 'ALLOCATE', { id, expectedVersion: reservation.version, placements }, result.placements.filter(p => !context.stays.some(s => s.reservationId === id && isUnchangedAllocation(s, p, reservation.mode))).map(p => ({ roomId: p.roomId, during: p.during })));
  return result;
}
export async function allocationRecommendation(db: ReservationDatabase, id: string, input: AllocationRecommendation) {
  const result = generateAllocationProposal(await allocationContext(db, id), input);
  result.warnings = (await reservationView(db, id)).reservation.warnings; return result;
}
/** Only pending live children are released. Completed and moved occupants are immutable history. */
export async function releaseStay(db: ReservationTransaction, id: string, status: 'CANCELLED' | 'UNUSED' | 'REPLACED', reason: string, actorId: string, eventId: string | null = null) {
  const stay = await db.selectFrom('room_stay').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
  const rows = await db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id', '=', id).orderBy('id').forUpdate().execute();
  if (stay.status !== 'RESERVED' || (stay.capacity_retained && status !== 'CANCELLED') || rows.some((o) => o.active && o.actual_check_in_at !== null)) throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const pending = rows.filter((o) => o.active && o.actual_check_in_at === null);
  const ids = pending.map((o) => o.id); const now = new Date();
  if (ids.length) {
    await db.updateTable('person_hold').set({ active: false }).where('occupant_id', 'in', ids).execute();
    await db.updateTable('room_stay_occupant').set({ active: false, release_kind: status, release_reason: reason, updated_at: now, version: sql<number>`version+1` }).where('id', 'in', ids).execute();
    for (const occupant of pending) await db.insertInto('stay_event').values({ id: randomUUID(), room_stay_id: id, occupant_id: occupant.id, type: status, actor_id: actorId, reservation_event_id: eventId, details: { reason: redactSensitiveText(reason) } }).execute();
  }
  await db.updateTable('bed_hold').set({ active: false }).where('room_stay_id', '=', id).execute();
  const used = rows.filter((o) => o.actual_check_in_at !== null && o.release_kind !== 'UNUSED');
  const preservesHistory = used.length > 0 || stay.actual_check_in_at !== null;
  const actualOut = used.flatMap((o) => o.actual_check_out_at ? [o.actual_check_out_at] : []).sort((a, b) => b.getTime() - a.getTime())[0] ?? stay.actual_check_out_at;
  await db.updateTable('room_stay').set({ status: preservesHistory ? 'CHECKED_OUT' : status, release_kind: preservesHistory ? 'CHECKED_OUT' : status,
    release_reason: preservesHistory ? (stay.release_reason ?? '实际入住历史保留；结束剩余待到安排') : reason,
    cancellation_event_id: eventId, capacity_retained: false, capacity_retention_event_id: null,
    actual_check_out_at: actualOut, updated_at: now, version: sql<number>`version+1` }).where('id', '=', id).execute();
  await db.insertInto('stay_event').values({ id: randomUUID(), room_stay_id: id, type: status, actor_id: actorId, reservation_event_id: eventId, details: { reason: redactSensitiveText(reason), occupantIds: ids, preservedActualHistory: preservesHistory } }).execute();
}
export async function commitAllocation(db: ReservationTransaction, id: string, expectedVersion: number, placements: AllocationPlacement[], actorId: string, confirmation?: CardRiskConfirmation, walkIn?: { intent: object; actualFrom: Date; ledgerCheckoutRooms?: ReadonlySet<string> }): Promise<ReservationChange> {
  const reservation = await lockReservation(db, id, expectedVersion, placements.map((p) => p.roomId));
  if (reservation.status !== 'ACTIVE') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const memberIds = [...new Set(placements.flatMap((p) => p.mode === 'PERSON' ? p.memberIds : []))].sort();
  const selectedMembers = memberIds.length ? await db.selectFrom('reservation_member').select(['id', 'person_id']).where('reservation_id', '=', id).where('id', 'in', memberIds).orderBy('id').forUpdate().execute() : [];
  const people = [...new Set(selectedMembers.map((m) => m.person_id))].sort();
  if (people.length) await db.selectFrom('person').select('id').where('id', 'in', people).orderBy('id').forNoKeyUpdate().execute();
  const context = await allocationContext(db, id, placements.map((p) => p.roomId));
  const result = validateAllocation(context, placements);
  const preserved = new Set(context.stays.filter((s) => s.reservationId === id && placements.some((p) => isUnchangedAllocation(s, p, reservation.mode))).map((s) => s.id));
  if (!result.allowed) { const issue = result.issues[0]; throw new ApiFailure(409, issue?.code ?? 'ALLOCATION_CONFLICT', { issues: result.issues }); }
  const replaced = context.stays.filter((s) => s.reservationId === id && s.status === 'RESERVED' && !s.capacityRetained && !preserved.has(s.id)).map((s) => s.id);
  await requireCardsReturned(db, replaced);
  const targets = result.placements.filter(p => !p.stayId || !preserved.has(p.stayId)).map(p => ({
    roomId: p.roomId, during: p.during, ...(walkIn ? { actualFrom: walkIn.actualFrom } : {}),
    ledgerCheckoutInProgress: walkIn?.ledgerCheckoutRooms?.has(p.roomId) === true,
  }));
  const cardRiskConfirmation = await requireCardRiskConfirmation(db, walkIn ? 'WALK_IN' : 'ALLOCATE',
    walkIn?.intent ?? { id, expectedVersion, placements }, targets, confirmation);
  // 已领取的注销无法撤回，台账提示前台重制，其余房间仍按原规则撤销排队命令。
  await cancelPendingRoomCheckouts(db, targets.filter(t => !t.ledgerCheckoutInProgress).map(t => t.roomId));
  for (const stayId of [...new Set(replaced)].sort()) await releaseStay(db, stayId, 'REPLACED', '前台调整分房', actorId);
  const createdStayIds: string[] = [];
  for (const placement of result.placements) {
    if (placement.stayId && preserved.has(placement.stayId)) continue;
    const stayId = randomUUID(); createdStayIds.push(stayId); const during = pgRange(placement.during);
    await db.insertInto('room_stay').values({ id: stayId, reservation_id: id, room_id: placement.roomId, during, exclusive: placement.allocationMode === 'EXCLUSIVE', gender_key: placement.gender, previous_stay_id: placement.stayId ?? null }).execute();
    const assignments = placement.bedAssignments.map((a) => ({ ...a, id: randomUUID() }));
    if (assignments.length) await db.insertInto('room_stay_occupant').values(assignments.map((a) => ({ id: a.id, room_stay_id: stayId, reservation_id: id, member_id: a.memberId, person_id: a.personId, room_id: placement.roomId, bed_id: a.bedId, during, active: true }))).execute();
    if (assignments.length) await db.insertInto('person_hold').values(assignments.map((a) => ({ id: randomUUID(), occupant_id: a.id, person_id: a.personId, during, active: true }))).execute();
    await db.insertInto('bed_hold').values(placement.heldBedIds.map((bedId) => ({ id: randomUUID(), room_stay_id: stayId, room_id: placement.roomId, bed_id: bedId, occupant_id: placement.allocationMode === 'EXCLUSIVE' ? null : assignments.find((a) => a.bedId === bedId)!.id, during, active: true }))).execute();
    await db.insertInto('stay_event').values({ id: randomUUID(), room_stay_id: stayId, type: 'ALLOCATED', actor_id: actorId, details: { mode: placement.allocationMode, memberCount: assignments.length } }).execute();
  }
  await db.updateTable('reservation').set({ version: reservation.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  await db.insertInto('reservation_event').values({ id: randomUUID(), reservation_id: id, type: 'ALLOCATED', actor_id: actorId, details: { placements: result.placements.length, createdStayIds, replacedStayIds: replaced } }).execute();
  return { status: 200, body: asJson(await reservationView(db, id)), entityType: 'reservation', entityId: id, audit: { version: reservation.version + 1, placements: result.placements.length, createdStayIds, replacedStayIds: replaced, ...(cardRiskConfirmation ? { cardRiskConfirmation } : {}) } };
}
