import type { CardBatch, CheckOutInput } from '@hms/contracts';
import { ApiFailure } from './errors.js';
import type { ReservationTransaction } from './reservation-common.js';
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
  requestedLinkIds?: readonly string[]) {
  const stayIds = batch.rooms.flatMap(room => room.stayId ? [room.stayId] : []);
  const stays = stayIds.length ? await db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id')
    .select(['s.id', 's.reservation_id', 's.version as stayVersion', 'r.version as reservationVersion'])
    .where('s.id', 'in', stayIds).where('s.status', '=', 'IN_HOUSE')
    .where('s.actual_check_in_at', 'is not', null).where('s.actual_check_out_at', 'is', null)
    .orderBy('s.reservation_id').orderBy('s.id').execute() : [];
  const departedRooms = selectDepartureRooms(batch.rooms, new Set(stays.map(stay => stay.id)), requestedLinkIds);
  const selected = new Set(departedRooms.map(room => room.stayId));
  const checkouts = new Map<string, CheckOutInput>();
  for (const stay of stays.filter(stay => selected.has(stay.id))) {
    const checkout: CheckOutInput = checkouts.get(stay.reservation_id) ?? {
      expectedVersion: stay.reservationVersion, occurrence: { kind: 'NOW' }, selections: [],
    };
    checkout.selections.push({
      scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.stayVersion, returnCardIds: [], capacityDisposition: 'RELEASE',
    });
    checkouts.set(stay.reservation_id, checkout);
  }

  const now = await stayClock(db);
  // 确认离店只允许本批次继续追收，不能视作所选房间的卡已收齐或在必达注销。
  for (const [reservationId, checkout] of checkouts) {
    await checkOutStays(db, reservationId, actor, checkout, now, { departingBatchId: batch.id });
  }
  return departedRooms;
}
