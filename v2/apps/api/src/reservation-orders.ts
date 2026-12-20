import { assertReservationDraftText, knownIdentityNumbers } from './reservation-personal-text.js';
import { lockBlacklistCatalog } from './blacklist-lock.js';
import { updateTeamRoster } from './team-roster.js';
import { saveTeamMetadata, teamMetadata } from './team-categories.js';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { type CreateReservationSchema, type UpdateReservationSchema, type CreateReservationDraftFromReservationSchema } from '@hms/contracts';
import { ProtectedDraftPayloadSchema, type ProtectedDraftPayload } from '@hms/domain/server';
import { asJson, requireVersion } from './inventory-common.js';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
import { dateInterval, pgRange, requirePersonalData, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { decryptDraft, decryptPersonDocument, draftResponse } from './reservation-drafts.js';
import { persistMembers } from './reservation-people.js';
import { reservationView, memberFacts } from './reservation-read.js';
import { lockReservation, requireCardsReturned } from './reservation-locks.js';
import { releaseStay } from './reservation-allocation.js';
export async function insertReservationRecord(db: ReservationTransaction, runtime: Runtime, actorId: string | null, payload: ProtectedDraftPayload) {
  requirePersonalData(runtime);
  const id = randomUUID();
  await db.insertInto('reservation').values({ id, reference: 'XH-' + id, source: payload.source, mode: payload.mode, during: pgRange(payload.during), contact: asJson(payload.contact), referrer: payload.referrer, remarks: payload.remarks, created_by: actorId }).execute();
  await saveTeamMetadata(db, id, payload.source, payload.team);
  await persistMembers(db, runtime, id, payload);
  await db.insertInto('reservation_event').values({ id: randomUUID(), reservation_id: id, type: 'CREATED', actor_id: actorId, details: { memberCount: payload.members.length, memberIds: payload.members.map(m=>m.id), source: payload.source, mode: payload.mode } }).execute();
  return id;
}
export async function createReservation(db: ReservationTransaction, runtime: Runtime, actorId: string, input: z.infer<typeof CreateReservationSchema>): Promise<ReservationChange> {
  const draft = await db.selectFrom('reservation_draft').selectAll().where('id', '=', input.draftId).where('actor_id', '=', actorId).forUpdate().executeTakeFirst();
  if (!draft) throw new ApiFailure(404, 'NOT_FOUND');
  requireVersion(draft.version, input.draftVersion);
  if (draft.reservation_id) return { status: 200, body: asJson(await reservationView(db, draft.reservation_id)), entityType: 'reservation', entityId: draft.reservation_id, audit: {}, notify: false, recordAudit: false };
  const payload = decryptDraft(runtime, draft);
  const id = await insertReservationRecord(db, runtime, actorId, payload);
  await db.updateTable('reservation_draft').set({ reservation_id: id, reservation_version: null, updated_at: new Date() }).where('id', '=', draft.id).execute();
  return { status: 201, body: asJson(await reservationView(db, id)), entityType: 'reservation', entityId: id, audit: { version: 1, memberCount: payload.members.length, memberIds: payload.members.map(m=>m.id), source: payload.source, mode: payload.mode } };
}
export async function editReservationDraft(db: ReservationTransaction, runtime: Runtime, id: string, actorId: string, input: z.infer<typeof CreateReservationDraftFromReservationSchema>): Promise<ReservationChange> {
  await lockBlacklistCatalog(db,'share');
  const reservation = await lockReservation(db, id, input.expectedVersion);
  if (reservation.status !== 'ACTIVE') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const members = (await memberFacts(db, id)).filter((m) => m.status === 'ACTIVE');
  const ids = members.map((m) => m.person_id);
  const identities = ids.length ? await db.selectFrom('person_identity').selectAll().where('person_id', 'in', ids).execute() : [];
  const view = (await reservationView(db, id)).reservation;
  const team = await teamMetadata(db, id);
  const payload = ProtectedDraftPayloadSchema.parse({ team: team ? { name: team.name, categoryId: team.categoryId } : null, source: reservation.source, mode: reservation.mode, during: view.during, contact: view.contact, referrer: reservation.referrer, remarks: reservation.remarks,
    members: members.map((m) => { const doc = m.document_type_snapshot === null ? undefined : identities.find((i) => i.person_id === m.person_id && i.doc_type === m.document_type_snapshot); return { id: m.id, personId: m.person_id, name: m.name_snapshot, gender: m.gender_snapshot, phone: m.phone_snapshot, document: doc ? { type: doc.doc_type, number: decryptPersonDocument(runtime, doc) } : null }; }) });
  assertReservationDraftText(payload,knownIdentityNumbers(runtime,identities));
  const old = await db.selectFrom('reservation_draft').select('id').where('id', '=', input.draftId).executeTakeFirst();
  if (old) throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const row = await db.insertInto('reservation_draft').values({ id: input.draftId, actor_id: actorId, reservation_id: id, reservation_version: reservation.version,
    payload_encrypted: asJson(requirePersonalData(runtime).drafts.encrypt(payload, { draftId: input.draftId, actorId })) }).returningAll().executeTakeFirstOrThrow();
  return { status: 200, body: asJson(draftResponse(runtime, row)), entityType: 'reservation_draft', entityId: row.id, audit: { reservationId: id, reservationVersion: reservation.version }, notify: false };
}
export async function updateReservation(db: ReservationTransaction, runtime: Runtime, id: string, actorId: string, input: z.infer<typeof UpdateReservationSchema>): Promise<ReservationChange> {
 await lockBlacklistCatalog(db,'share');
  const reservation = await lockReservation(db, id, input.expectedVersion);
  if (reservation.source === 'TEAM') return updateTeamRoster(db, runtime, id, actorId, input);
  if (reservation.status !== 'ACTIVE') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const stays = await db.selectFrom('room_stay').select(['id', 'status']).where('reservation_id', '=', id).execute();
  if (stays.some((s) => s.status === 'IN_HOUSE' || s.status === 'CHECKED_OUT' || s.status === 'MOVED')) throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const draft = await db.selectFrom('reservation_draft').selectAll().where('id', '=', input.draftId).where('actor_id', '=', actorId).forUpdate().executeTakeFirst();
  if (!draft) throw new ApiFailure(404, 'NOT_FOUND');
  if (draft.reservation_id !== id || draft.reservation_version !== input.expectedVersion) throw new ApiFailure(409, 'STALE_VERSION');
  requireVersion(draft.version, input.draftVersion);
  const payload = decryptDraft(runtime, draft);
  if (payload.mode !== reservation.mode) throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  const currentMembers = (await memberFacts(db, id)).filter((m) => m.status === 'ACTIVE');
  const oldDuring = dateInterval(reservation.during);
  const allocationChanged = oldDuring.from !== payload.during.from || oldDuring.to !== payload.during.to
    || (reservation.mode === 'PERSON' && (currentMembers.length !== payload.members.length || payload.members.some((m) => {
      const old = currentMembers.find((row) => row.id === m.id);
      return !old || old.gender_snapshot !== m.gender || (m.personId !== null && m.personId !== old.person_id);
    })));
  const reserved = allocationChanged ? stays.filter((s) => s.status === 'RESERVED').map((s) => s.id) : [];
  await requireCardsReturned(db, reserved);
  // Only occupancy-affecting edits invalidate the proposal; contact, notes and certificate display keep the existing stays.
  for (const stayId of reserved.sort()) await releaseStay(db, stayId, 'REPLACED', '订单日期或名单已修改，待重新分房', actorId);
  await db.updateTable('reservation').set({ source: payload.source, during: pgRange(payload.during), contact: asJson(payload.contact), referrer: payload.referrer, remarks: payload.remarks, version: reservation.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  await saveTeamMetadata(db, id, payload.source, payload.team);
  await persistMembers(db, runtime, id, payload);
  await db.updateTable('reservation_draft').set({ reservation_version: reservation.version + 1, updated_at: new Date() }).where('id', '=', draft.id).execute();
  await db.insertInto('reservation_event').values({ id: randomUUID(), reservation_id: id, type: 'UPDATED', actor_id: actorId, details: { version: reservation.version + 1, replacedStayIds: reserved } }).execute();
  return { status: 200, body: asJson(await reservationView(db, id)), entityType: 'reservation', entityId: id, audit: { version: reservation.version + 1, memberCount: payload.members.length, memberIds: [...new Set([...currentMembers.map(m=>m.id), ...payload.members.map(m=>m.id)])], replacedStayIds: reserved, dateChanged: oldDuring.from!==payload.during.from||oldDuring.to!==payload.during.to, beforeDuring: oldDuring, afterDuring: payload.during } };
}
