import { randomUUID } from 'node:crypto';
import { CardBatchResponseSchema, checkoutWarningMessage, type CardBatch, type CreateCardBatch, type EditCardBatchRooms, type ReturnCards } from '@hms/contracts';
import { businessDateAt, ledgerReturnTotal } from '@hms/domain';
import type { Runtime } from './runtime.js';
import { lockCardIdentities, requireCardIdentityAvailable } from './card-identity.js';
import { withCardRiskAudit } from './card-risk.js';
import { withRoomClearance } from './reservation-locks.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import type { ReservationChange, ReservationTransaction } from './reservation-common.js';
import { stayClock } from './stay-common.js';
import { loadBatch } from './ledger-read.js';
import { addBatchRooms, removeBatchRoom } from './ledger-rooms.js';
import { departBatchRooms } from './ledger-departures.js';
import { lockApprovalAndTemplate } from './approval-common.js';
import { canRegisterApproval } from './approval-read.js';

function snapshot(batch: CardBatch) {
  return {
    approvalInboxId: batch.approvalInboxId ?? null, approvalRevoked: batch.approvalRevoked ?? false,
    arrivalOn: batch.arrivalOn ?? null, departureOn: batch.departureOn ?? null,
    issuedAt: batch.issuedAt, manualFallback: batch.manualFallback, cardCount: batch.cardCount, headcount: batch.headcount, purpose: batch.purpose, expiresOn: batch.expiresOn,
    returnedCount: batch.returnedCount, markedDisabledInLock: batch.markedDisabledInLock, needsReview: batch.needsReview,
    roomIds: batch.rooms.map(r => r.roomId), stayIds: batch.rooms.flatMap(r => r.stayId ? [r.stayId] : []),
  };
}

function change(before: CardBatch | null, batch: CardBatch, options: {
  manualFallback?: boolean | undefined;
  checkoutRoomIds?: string[];
  departedRooms?: Awaited<ReturnType<typeof departBatchRooms>> | undefined;
} = {}): ReservationChange {
  const { manualFallback = false, departedRooms, checkoutRoomIds = [] } = options;
  const checkoutWarning = checkoutRoomIds.length ? { roomIds: checkoutRoomIds, message: checkoutWarningMessage } : undefined;
  const rooms = [...(before?.rooms ?? []), ...batch.rooms];
  return {
    status: before ? 200 : 201, entityType: 'card_batch', entityId: batch.id, notify: false,
    body: asJson(CardBatchResponseSchema.parse({ batch, ...(checkoutWarning ? { checkoutWarning } : {}), ...(departedRooms ? { departedRooms } : {}) })),
    audit: {
      manualFallback,
      roomIds: [...new Set(rooms.map(r => r.roomId))],
      stayIds: [...new Set(rooms.flatMap(r => r.stayId ? [r.stayId] : []))],
      ...(departedRooms ? { type: 'CHECKED_OUT', affectedStayIds: departedRooms.map(room => room.stayId) } : {}),
      before: before ? snapshot(before) : {}, after: snapshot(batch),
    },
  };
}

export async function createBatch(db: ReservationTransaction, runtime: Runtime, actor: string, input: CreateCardBatch) {
  const now = await stayClock(db);
  const issuedAt = input.occurredAt ? new Date(input.occurredAt) : now;
  const age = now.getTime() - issuedAt.getTime();
  if (!Number.isFinite(age) || age < 0 || age > 7 * 86_400_000) throw new ApiFailure(400, 'VALIDATION_ERROR', {
    fields: [{ field: 'occurredAt', message: '制卡时间不能晚于现在，也不能早于 7 天前。' }],
  });
  const today = businessDateAt(now);
  const registerOnly = input.registerOnly || input.expiresOn < today;
  const id = randomUUID();
  if (input.approvalInboxId) {
    const { inbox, mapping } = await lockApprovalAndTemplate(db, runtime, input.approvalInboxId);
    if (inbox.revoked_at) throw new ApiFailure(409, 'APPROVAL_REVOKED');
    if (!canRegisterApproval(inbox, mapping)) throw new ApiFailure(409, 'APPROVAL_DETAILS_UNAVAILABLE');
    // 人数未登记时，新增批次后已登记人数仍为 null。比较所见进度，允许核对后继续加批。
    const expected = input.expectedApprovalProgress;
    const { effective_total: total, registered_count: registered } = inbox;
    const { batches } = await db.selectFrom('card_batch').where('approval_inbox_id', '=', inbox.id)
      .select(eb => eb.fn.countAll().as('batches')).executeTakeFirstOrThrow();
    if (!expected || expected.version !== inbox.version || expected.total !== total ||
      expected.registered !== registered || expected.batchCount !== Number(batches)) {
      const progress = registered === null || total === null ? '人数待核对' : `已办 ${registered} 人 / 共 ${total} 人`;
      throw new ApiFailure(409, 'APPROVAL_PROGRESS_STALE', {
        fields: [{ field: 'members', message: `当前已登记 ${batches} 批，${progress}。` }],
      });
    }
  }
  await db.insertInto('card_batch').values({
    approval_inbox_id: input.approvalInboxId ?? null,
    arrival_on: input.arrivalOn ?? null, departure_on: input.departureOn ?? null,
    id, recipient_name: input.recipientName, headcount: input.headcount, card_count: input.cardCount,
    purpose: input.purpose, expires_on: input.expiresOn, team_name: input.teamName, remarks: input.remarks,
    issued_by: actor, issued_at: issuedAt, needs_review: registerOnly && input.rooms.length > 0,
    manual_fallback: input.manualFallback === true,
  }).execute();
  const { proof, checkoutRoomIds } = await addBatchRooms(db, runtime, actor, { id, expiresOn: input.expiresOn, rooms: [] },
    { ...input, registerOnly }, now, issuedAt);
  const printedCardNumbers = input.cardNumbers.filter(n => n !== null);
  await lockCardIdentities(db, { printedCardNumbers });
  for (const printedCardNumber of printedCardNumbers) await requireCardIdentityAvailable(db, { printedCardNumber });
  if (input.cardNumbers.length) await db.insertInto('card_batch_number').values(
    input.cardNumbers.map((number, i) => ({ batch_id: id, position: i + 1, printed_number: number })),
  ).execute();
  return withCardRiskAudit(change(null, await loadBatch(db, id, today), { manualFallback: input.manualFallback, checkoutRoomIds }), proof);
}

export async function returnCards(db: ReservationTransaction, actor: string, id: string, input: ReturnCards) {
  const today = businessDateAt(await stayClock(db));
  const before = await loadBatch(db, id, today);
  if (input.markedDisabledInLock) {
    // 旧请求仍可按原键取回执。首次送达时，缺少清单只允许确认无房批次。
    const expected = new Set(input.expectedRoomLinkIds);
    if (expected.size !== before.rooms.length || before.rooms.some(room => !expected.has(room.linkId))) {
      throw new ApiFailure(409, 'LEDGER_ROOMS_STALE');
    }
  }
  if (before.returnedCount !== input.expectedReturnedCount) throw new ApiFailure(409, 'LEDGER_RETURN_STALE');
  const total = input.count === 0 && input.confirmDeparture ? before.returnedCount
    : ledgerReturnTotal(before.cardCount, before.returnedCount, input.count, input.markedDisabledInLock);
  if (total === null) throw new ApiFailure(409, 'VALIDATION_ERROR', {
    remaining: before.cardCount - before.returnedCount,
    fields: [{ field: 'count', message: '本次收回张数超过未收张数。' }],
  });
  const departedRooms = input.confirmDeparture ? await departBatchRooms(db, actor, before, input) : undefined;
  const disabled = before.markedDisabledInLock || input.markedDisabledInLock === true;
  await db.updateTable('card_batch').set({ returned_count: total, marked_disabled_in_lock: disabled })
    .where('id', '=', id).execute();
  return change(before, await loadBatch(db, id, today), { departedRooms });
}

export async function editBatchRooms(db: ReservationTransaction, runtime: Runtime, actor: string, id: string, input: EditCardBatchRooms) {
  const now = await stayClock(db);
  const today = businessDateAt(now);
  const before = await loadBatch(db, id, today);
  if (before.source === 'IMPORT') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT', { reason: '历史批次的房间关联在导入时确认。' });
  let addition;
  let removal;
  if (input.action === 'add') {
    if (before.status === 'returned') throw new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
    addition = await addBatchRooms(db, runtime, actor, before, { ...input, registerOnly: input.registerOnly || before.status === 'overdue' }, now);
  } else {
    removal = await removeBatchRoom(db, actor, before, input, now);
  }
  const after = await loadBatch(db, id, today);
  after.needsReview = after.rooms.some(room => room.stayId === null);
  const fallback = input.action === 'add' && input.manualFallback === true;
  after.manualFallback ||= fallback;
  // 整批注销不能覆盖新加的房间，移除房间则没有扩大范围。
  if (input.action === 'add') after.markedDisabledInLock = false;
  await db.updateTable('card_batch').set({ needs_review: after.needsReview, manual_fallback: after.manualFallback,
    marked_disabled_in_lock: after.markedDisabledInLock })
    .where('id', '=', id).execute();
  const result = withCardRiskAudit(change(before, after, { manualFallback: fallback, checkoutRoomIds: addition?.checkoutRoomIds ?? [] }), addition?.proof ?? null);
  if (removal) {
    result.protectedReason = removal.protectedReason;
    result.auditEventId = removal.protectedReason.eventId;
    if (input.action === 'remove' && input.confirmRoomCardsCleared) return withRoomClearance(result, [removal.roomId]);
  }
  return result;
}
