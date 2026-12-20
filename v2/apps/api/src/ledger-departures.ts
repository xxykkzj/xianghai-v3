import type { CardBatch, CheckOutInput, ReturnCards } from '@hms/contracts';
import { ApiFailure } from './errors.js';
import type { ReservationTransaction } from './reservation-common.js';
import { lockReservationRooms } from './reservation-locks.js';
import { stayClock } from './stay-common.js';
import { checkOutStays } from './stay-operations.js';

type RoomLink = Pick<CardBatch['rooms'][number], 'linkId' | 'roomId' | 'stayId'>;

export function selectDepartureRooms(rooms: readonly RoomLink[], inHouseStayIds: ReadonlySet<string>,
  requestedLinkIds?: readonly string[]) {
  const requested = requestedLinkIds && new Set(requestedLinkIds);
  const selected = rooms.flatMap(({ linkId, roomId, stayId }) =>
    stayId && inHouseStayIds.has(stayId) && (!requested || requested.has(linkId))
      ? [{ linkId, roomId, stayId }] : [],
  );
  if (!selected.length || (requested && selected.length !== requested.size)) {
    throw new ApiFailure(409, 'STAY_SELECTION_INVALID', {
      reason: requested ? '所选房间必须关联本批次当前在住的住宿段。' : '本批次没有可确认离店的在住住宿段。',
    });
  }
  return selected;
}

export async function departBatchRooms(db: ReservationTransaction, actor: string, batch: CardBatch,
  { departureLinkIds, expectedStayVersions }: ReturnCards) {
  const stayIds = batch.rooms.flatMap(room => room.stayId ? [room.stayId] : []);
  const stays = stayIds.length ? await db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id')
    .select(['s.id', 's.reservation_id', 's.version as stayVersion', 'r.version as reservationVersion'])
    .where('s.id', 'in', stayIds).where('s.status', '=', 'IN_HOUSE')
    .where('s.actual_check_in_at', 'is not', null).where('s.actual_check_out_at', 'is', null)
    .orderBy('s.reservation_id').orderBy('s.id').execute() : [];
  const inHouse = new Set(stays.map(stay => stay.id));
  if (!expectedStayVersions || Object.keys(expectedStayVersions).some(id => !inHouse.has(id))) {
    throw new ApiFailure(409, 'LEDGER_RETURN_STALE');
  }
  const departedRooms = selectDepartureRooms(batch.rooms, inHouse, departureLinkIds);
  if (departedRooms.length !== Object.keys(expectedStayVersions).length) throw new ApiFailure(409, 'LEDGER_RETURN_STALE');
  const selected = new Set(departedRooms.map(room => room.stayId));
  const checkouts = new Map<string, CheckOutInput>();
  for (const stay of stays.filter(stay => selected.has(stay.id))) {
    const expectedStayVersion = expectedStayVersions[stay.id];
    if (expectedStayVersion !== stay.stayVersion) throw new ApiFailure(409, 'LEDGER_RETURN_STALE');
    const checkout: CheckOutInput = checkouts.get(stay.reservation_id) ?? {
      expectedVersion: stay.reservationVersion, occurrence: { kind: 'NOW' }, selections: [],
    };
    checkout.selections.push({
      scope: 'ROOM', stayId: stay.id, expectedStayVersion, returnCardIds: [], capacityDisposition: 'RELEASE',
    });
    checkouts.set(stay.reservation_id, checkout);
  }

  // 普通退房会锁订单的全部房间，包括本次未选中的住宿段。跨订单也要与普通分房同序。
  const orderRooms = db.selectFrom('room_stay').select('room_id')
    .where('reservation_id', 'in', [...checkouts.keys()]).distinct();
  const roomIds = (await orderRooms.execute()).map(room => room.room_id);
  try {
    await lockReservationRooms(db, roomIds);
    // 等锁期间若订单加了房，继续逐单补锁会再次打乱顺序。
    if (await orderRooms.where('room_id', 'not in', roomIds).executeTakeFirst()) throw new ApiFailure(409, 'LEDGER_RETURN_STALE');
    const now = await stayClock(db);
    // 确认离店只允许本批次继续追收，不能视作所选房间的卡已收齐或在必达注销。
    for (const [reservationId, checkout] of checkouts) {
      await checkOutStays(db, reservationId, actor, checkout, now, { departingBatchId: batch.id });
    }
  } catch (error) {
    // 等房间锁时也可能有人续住，统一按原收卡请求已过时处理。
    if (error instanceof ApiFailure && error.code === 'STALE_VERSION') throw new ApiFailure(409, 'LEDGER_RETURN_STALE');
    throw error;
  }
  return departedRooms;
}
