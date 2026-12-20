import { randomUUID } from 'node:crypto';
import { CardBatchResponseSchema, type CardBatch, type CreateCardBatch, type EditCardBatchRooms, type ReturnCards } from '@hms/contracts';
import { businessDateAt, ledgerReturnTotal, ledgerStatus } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import type { ReservationChange, ReservationTransaction } from './reservation-common.js';
import { stayClock } from './stay-common.js';
import { loadBatch } from './ledger-read.js';
import { addBatchRooms, removeBatchRoom } from './ledger-rooms.js';

function snapshot(batch: CardBatch) {
  return {
    cardCount: batch.cardCount, headcount: batch.headcount, purpose: batch.purpose, expiresOn: batch.expiresOn,
    returnedCount: batch.returnedCount, markedDisabledInLock: batch.markedDisabledInLock, needsReview: batch.needsReview,
    roomIds: batch.rooms.map(r => r.roomId), stayIds: batch.rooms.flatMap(r => r.stayId ? [r.stayId] : []),
  };
}

function change(before: CardBatch | null, batch: CardBatch): ReservationChange {
  const rooms = [...(before?.rooms ?? []), ...batch.rooms];
  return {
    status: before ? 200 : 201, entityType: 'card_batch', entityId: batch.id, notify: false,
    body: asJson(CardBatchResponseSchema.parse({ batch })),
    audit: {
      roomIds: [...new Set(rooms.map(r => r.roomId))],
      stayIds: [...new Set(rooms.flatMap(r => r.stayId ? [r.stayId] : []))],
      before: before ? snapshot(before) : {}, after: snapshot(batch),
    },
  };
}

export async function createBatch(db: ReservationTransaction, runtime: Runtime, actor: string, input: CreateCardBatch) {
  const now = await stayClock(db);
  const id = randomUUID();
  await db.insertInto('card_batch').values({
    id, recipient_name: input.recipientName, headcount: input.headcount, card_count: input.cardCount,
    purpose: input.purpose, expires_on: input.expiresOn, team_name: input.teamName, remarks: input.remarks,
    issued_by: actor, issued_at: now, needs_review: input.registerOnly,
  }).execute();
  if (input.cardNumbers.length) await db.insertInto('card_batch_number').values(
    input.cardNumbers.map((number, i) => ({ batch_id: id, position: i + 1, printed_number: number })),
  ).execute();
  await addBatchRooms(db, runtime, actor, { id, expiresOn: input.expiresOn, rooms: [] }, input.rooms, input.registerOnly, now);
  return change(null, await loadBatch(db, id, businessDateAt(now)));
}

export async function returnCards(db: ReservationTransaction, id: string, input: ReturnCards) {
  const today = businessDateAt(await stayClock(db));
  const before = await loadBatch(db, id, today);
  const total = ledgerReturnTotal(before.cardCount, before.returnedCount, input.count);
  if (total === null) throw new ApiFailure(409, 'VALIDATION_ERROR', {
    remaining: before.cardCount - before.returnedCount,
    fields: [{ field: 'count', message: '本次收回张数超过未收张数。' }],
  });
  const disabled = before.markedDisabledInLock || input.markedDisabledInLock === true;
  await db.updateTable('card_batch').set({ returned_count: total, marked_disabled_in_lock: disabled })
    .where('id', '=', id).execute();
  return change(before, { ...before, returnedCount: total, markedDisabledInLock: disabled,
    status: ledgerStatus(before.cardCount, total, before.expiresOn, today) });
}

export async function editBatchRooms(db: ReservationTransaction, runtime: Runtime, actor: string, id: string, input: EditCardBatchRooms) {
  const now = await stayClock(db);
  const today = businessDateAt(now);
  const before = await loadBatch(db, id, today);
  let protectedReason;
  if (input.action === 'add') {
    if (before.status === 'returned') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
    await addBatchRooms(db, runtime, actor, before, input.rooms, input.registerOnly, now);
    if (input.registerOnly) await db.updateTable('card_batch').set({ needs_review: true }).where('id', '=', id).execute();
  } else {
    protectedReason = await removeBatchRoom(db, actor, before, input.linkId, input.reason, now);
  }
  const result = change(before, await loadBatch(db, id, today));
  if (protectedReason) result.protectedReason = protectedReason;
  return result;
}
