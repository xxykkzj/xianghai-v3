import { randomUUID } from 'node:crypto';
import { AllocationConflictDetailsSchema, errorMessages, type AllocationPlacement, type CardBatch, type CreateCardBatch, type EditCardBatchRooms } from '@hms/contracts';
import { businessDateAt, ledgerStayRange } from '@hms/domain';
import type { JsonValue } from '@hms/db';
import { prepareStayReasons, protectedStayReasonText } from './stay-reasons.js';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
import type { ReservationTransaction } from './reservation-common.js';
import { insertReservationRecord } from './reservation-orders.js';
import { lockReservationRooms } from './reservation-locks.js';
import { blockingRoomCheckouts } from './card-risk.js';
import { commitAllocation } from './reservation-allocation.js';
import { requireActualSpace } from './stay-common.js';
import { markUnusedStay, recordCheckIn } from './stay-operations.js';

type Addition = CreateCardBatch | Extract<EditCardBatchRooms, { action: 'add' }>;

async function occupy(db: ReservationTransaction, runtime: Runtime, actor: string, batchId: string,
  input: Addition, expiresOn: string, now: Date, at: Date, ledgerCheckoutRooms: ReadonlySet<string>) {
  const { confirmCardRisk, ...intent } = input;
  const { rooms } = input;
  const during = ledgerStayRange(businessDateAt(at), expiresOn);
  if (!during) throw new ApiFailure(409, 'CARD_VALIDITY_INVALID', { expiresOn });
  // 每次加房单独建无名单预约，完整分房方案不会替换原批次已分配的房间。
  const reservationId = await insertReservationRecord(db, runtime, actor, {
    source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during, members: [],
    team: null, contact: null, referrer: null, remarks: '',
  });
  const ids = rooms.map(r => r.roomId);
  const facts = await db.selectFrom('room as r').leftJoin('room_type as t', 't.id', 'r.room_type_id')
    .innerJoin('building as b', 'b.id', 'r.building_id')
    .select(['b.key_mode', 'b.name as buildingName', 'r.id', 'r.number', 'r.version', 'r.gender_policy', 't.gender_policy as typeGender'])
    .where('r.id', 'in', ids).execute();
  const byId = new Map(facts.map(r => [r.id, r]));
  const placements = rooms.map<AllocationPlacement>(({ roomId, gender }) => {
    const fact = byId.get(roomId)!;
    if (fact.key_mode === 'DEVICE' && !input.manualFallback) throw new ApiFailure(409, 'CARD_MODE_UNAVAILABLE', {
      issues: [{ roomId, roomNumber: fact.number, buildingName: fact.buildingName, message: '设备模式楼栋请走设备制卡' }],
    });
    const policy = gender ?? fact.gender_policy ?? fact.typeGender ?? 'ANY';
    if (policy === 'ANY') throw new ApiFailure(409, 'ALLOCATION_GENDER', {
      issues: [{ roomId, roomNumber: fact.number, buildingName: fact.buildingName, message: '请为这间房选择入住性别。' }],
    });
    return { clientId: randomUUID(), roomId, roomVersion: fact.version, during,
      mode: 'ROOM_BLOCK', allocationMode: 'EXCLUSIVE', gender: policy };
  });
  // 回滚后预约和分房行会重新生成，风险快照只绑定原业务输入和锁定的房间事实。
  const allocation = await commitAllocation(db, reservationId, 1, placements, actor, confirmCardRisk, {
    actualFrom: at, ledgerCheckoutRooms,
    intent: { ledger: intent, ...('action' in input ? { batchId } : {}),
      rooms: placements.map(p => ({ roomId: p.roomId, version: p.roomVersion, gender: p.mode === 'ROOM_BLOCK' ? p.gender : null })) },
  }).catch((error: unknown) => {
    if (!(error instanceof ApiFailure)) throw error;
    const details = AllocationConflictDetailsSchema.safeParse(error.details);
    if (!details.success) throw error;
    throw new ApiFailure(error.status, error.code, { issues: details.data.issues.map(issue => {
      const room = issue.roomId && byId.get(issue.roomId);
      return room ? { ...issue, buildingName: room.buildingName, roomNumber: room.number } : issue;
    }) });
  });
  const stays = await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', reservationId).execute();
  for (const stay of stays) {
    try {
      await requireActualSpace(db, stay, [], at);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      const room = byId.get(stay.room_id)!;
      throw new ApiFailure(error.status, error.code, { ...error.details, issues: [{
        code: error.code, roomId: stay.room_id, roomNumber: room.number,
        buildingName: room.buildingName, message: errorMessages[error.code],
      }] });
    }
  }
  // 前台已在必达制卡，台账是此路径的制卡凭据，不生成逐卡记录。
  await recordCheckIn(db, reservationId, actor, stays.map(stay => ({ stay, occupants: [] })),
    'occurredAt' in input && input.occurredAt
      ? { kind: 'BACKFILL', occurredAt: input.occurredAt, reason: '房卡台账补登记' } : { kind: 'NOW' }, at, now);
  return {
    stays: new Map(stays.map(stay => [stay.room_id, stay.id])),
    proof: (allocation.audit as Record<string, JsonValue>)['cardRiskConfirmation'] ?? null,
  };
}

export async function addBatchRooms(db: ReservationTransaction, runtime: Runtime, actor: string,
  batch: Pick<CardBatch, 'id' | 'expiresOn' | 'rooms'>, input: Addition, now: Date, at = now) {
  const { rooms, registerOnly } = input;
  if (!rooms.length) return { proof: null, checkoutRoomIds: [] };
  const duplicate = batch.rooms.find(link => rooms.some(room => room.roomId === link.roomId));
  if (duplicate) throw new ApiFailure(409, 'ALLOCATION_CONFLICT', {
    issues: [{ roomId: duplicate.roomId, roomNumber: duplicate.roomNumber, buildingName: duplicate.buildingName, message: '本批次已登记这个房间。' }],
  });
  const ids = rooms.map(room => room.roomId);
  // 领取和回报也持有房间锁。超时转为未知后仍可能收到迟到的结果。
  await lockReservationRooms(db, ids);
  const outstanding = await blockingRoomCheckouts(db, ids).select('room_id').distinct().orderBy('room_id').execute();
  const checkoutRoomIds = outstanding.map(row => row.room_id!);
  const allocation = registerOnly ? null : await occupy(db, runtime, actor, batch.id, input, batch.expiresOn, now, at,
    new Set(checkoutRoomIds));
  await db.insertInto('card_batch_room').values(rooms.map(room => ({
    id: randomUUID(), batch_id: batch.id, room_id: room.roomId, added_at: at,
    stay_id: allocation ? allocation.stays.get(room.roomId)! : null,
  }))).execute();
  return { proof: allocation?.proof ?? null, checkoutRoomIds };
}

export async function removeBatchRoom(db: ReservationTransaction, actor: string, batch: CardBatch,
  input: Extract<EditCardBatchRooms, { action: 'remove' }>, now: Date) {
  const { linkId, reason, confirmRoomCardsCleared } = input;
  // 按关联编号移除，避免过期页面误撤后来重新加入的同一房间。
  const link = batch.rooms.find(r => r.linkId === linkId);
  if (!link) throw new ApiFailure(409, 'STALE_VERSION');
  if (batch.returnedCount < batch.cardCount && !confirmRoomCardsCleared) {
    throw new ApiFailure(409, 'CARD_RETURN_REQUIRED', {
      batchId: batch.id, roomId: link.roomId, roomNumber: link.roomNumber, buildingName: link.buildingName,
      reason: '请确认这间房的卡已收回或已在必达按房退房。',
    });
  }
  const protectedReason = prepareStayReasons(db, actor, input);
  if (!protectedReason) throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE');
  if (link.stayId && link.reservationId) {
    const stay = await db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id')
      .select(['s.status', 's.version', 'r.version as reservationVersion']).where('s.id', '=', link.stayId).executeTakeFirstOrThrow();
    if (stay.status !== 'IN_HOUSE' && stay.status !== 'RESERVED') throw new ApiFailure(409, 'STAY_STATE_CONFLICT');
    await markUnusedStay(db, link.reservationId, link.stayId, actor,
      { expectedVersion: stay.reservationVersion, expectedStayVersion: stay.version, reason, confirmRoomCardsCleared }, now);
  }
  await db.updateTable('card_batch_room').set({ removed_at: now, removed_by: actor, removal_reason: protectedStayReasonText,
    removal_reason_event_id: protectedReason.eventId })
    .where('id', '=', linkId).where('removed_at', 'is', null).executeTakeFirstOrThrow();
  return { protectedReason, roomId: link.roomId };
}
