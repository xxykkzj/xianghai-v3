import { randomUUID } from 'node:crypto';
import { errorMessages, type AllocationPlacement, type CardBatch, type CreateCardBatch } from '@hms/contracts';
import { businessDateAt, ledgerStayRange } from '@hms/domain';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
import type { ReservationTransaction } from './reservation-common.js';
import { insertReservationRecord } from './reservation-orders.js';
import { lockReservationRooms } from './reservation-locks.js';
import { commitAllocation } from './reservation-allocation.js';
import { requireActualSpace } from './stay-common.js';
import { markUnusedStay, recordCheckIn } from './stay-operations.js';

type Rooms = CreateCardBatch['rooms'];

async function occupy(db: ReservationTransaction, runtime: Runtime, actor: string, rooms: Rooms, expiresOn: string, now: Date) {
  const during = ledgerStayRange(businessDateAt(now), expiresOn);
  if (!during) throw new ApiFailure(409, 'CARD_VALIDITY_INVALID', { expiresOn });
  // 每次加房单独建无名单预约，完整分房方案不会替换原批次已分配的房间。
  const reservationId = await insertReservationRecord(db, runtime, actor, {
    source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during, members: [],
    team: null, contact: null, referrer: null, remarks: '',
  });
  const ids = rooms.map(r => r.roomId);
  await lockReservationRooms(db, ids);
  const facts = await db.selectFrom('room as r').leftJoin('room_type as t', 't.id', 'r.room_type_id')
    .select(['r.id', 'r.number', 'r.version', 'r.gender_policy', 't.gender_policy as typeGender'])
    .where('r.id', 'in', ids).execute();
  const byId = new Map(facts.map(r => [r.id, r]));
  const placements = rooms.map<AllocationPlacement>(({ roomId, gender }) => {
    const fact = byId.get(roomId)!;
    const policy = gender ?? fact.gender_policy ?? fact.typeGender ?? 'ANY';
    if (policy === 'ANY') throw new ApiFailure(409, 'ALLOCATION_GENDER', {
      issues: [{ roomId, roomNumber: fact.number, message: '请为这间房选择入住性别。' }],
    });
    return { clientId: randomUUID(), roomId, roomVersion: fact.version, during,
      mode: 'ROOM_BLOCK', allocationMode: 'EXCLUSIVE', gender: policy };
  });
  await commitAllocation(db, reservationId, 1, placements, actor);
  const stays = await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', reservationId).execute();
  for (const stay of stays) {
    try {
      await requireActualSpace(db, stay, [], now);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      throw new ApiFailure(error.status, error.code, { ...error.details, issues: [{
        code: error.code, roomId: stay.room_id, roomNumber: byId.get(stay.room_id)!.number, message: errorMessages[error.code],
      }] });
    }
  }
  // 前台已在必达制卡，台账是此路径的制卡凭据，不生成逐卡记录。
  await recordCheckIn(db, reservationId, actor, stays.map(stay => ({ stay, occupants: [] })), { kind: 'NOW' }, now, now);
  return new Map(stays.map(stay => [stay.room_id, stay.id]));
}

export async function addBatchRooms(db: ReservationTransaction, runtime: Runtime, actor: string,
  batch: Pick<CardBatch, 'id' | 'expiresOn' | 'rooms'>, rooms: Rooms, registerOnly: boolean, now: Date) {
  if (!rooms.length) return;
  const duplicate = batch.rooms.find(link => rooms.some(room => room.roomId === link.roomId));
  if (duplicate) throw new ApiFailure(409, 'ALLOCATION_CONFLICT', {
    issues: [{ roomId: duplicate.roomId, roomNumber: duplicate.roomNumber, message: '本批次已登记这个房间。' }],
  });
  const stays = registerOnly ? null : await occupy(db, runtime, actor, rooms, batch.expiresOn, now);
  await db.insertInto('card_batch_room').values(rooms.map(room => ({
    id: randomUUID(), batch_id: batch.id, room_id: room.roomId, added_at: now,
    stay_id: stays ? stays.get(room.roomId)! : null,
  }))).execute();
}

export async function removeBatchRoom(db: ReservationTransaction, actor: string, batch: CardBatch,
  linkId: string, reason: string, now: Date) {
  // 按关联编号移除，避免过期页面误撤后来重新加入的同一房间。
  const link = batch.rooms.find(r => r.linkId === linkId);
  if (!link) throw new ApiFailure(409, 'STALE_VERSION');
  let protectedReason;
  if (link.stayId && link.reservationId) {
    const stay = await db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id')
      .select(['s.status', 's.version', 'r.version as reservationVersion']).where('s.id', '=', link.stayId).executeTakeFirstOrThrow();
    if (stay.status !== 'IN_HOUSE' && stay.status !== 'RESERVED') throw new ApiFailure(409, 'STAY_STATE_CONFLICT');
    const change = await markUnusedStay(db, link.reservationId, link.stayId, actor,
      { expectedVersion: stay.reservationVersion, expectedStayVersion: stay.version, reason }, now);
    protectedReason = change.protectedReason;
  }
  await db.updateTable('card_batch_room').set({ removed_at: now, removed_by: actor, removal_reason: reason })
    .where('id', '=', linkId).where('removed_at', 'is', null).executeTakeFirstOrThrow();
  return protectedReason;
}
