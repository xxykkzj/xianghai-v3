import { ApiFailure } from './errors.js';
import { requireVersion } from './inventory-common.js';
import type { ReservationTransaction } from './reservation-common.js';
/** Catalog ancestors are shared reads; only the selected rooms serialize competing inventory writes. */
export async function lockReservationRooms(db: ReservationTransaction, roomIds: readonly string[]) {
  const ids = [...new Set(roomIds)].sort(); if (!ids.length) return;
  const before = await db.selectFrom('room').select(['id', 'building_id', 'floor_id', 'room_type_id']).where('id', 'in', ids).orderBy('id').execute();
  if (before.length !== ids.length) throw new ApiFailure(404, 'NOT_FOUND');
  const buildings = [...new Set(before.map((r) => r.building_id))].sort();
  const floors = [...new Set(before.map((r) => r.floor_id))].sort();
  const types = [...new Set(before.flatMap((r) => r.room_type_id ? [r.room_type_id] : []))].sort();
  await db.selectFrom('building').select('id').where('id', 'in', buildings).orderBy('id').forShare().execute();
  await db.selectFrom('floor').select('id').where('id', 'in', floors).orderBy('id').forShare().execute();
  if (types.length) await db.selectFrom('room_type').select('id').where('id', 'in', types).orderBy('id').forShare().execute();
  const after = await db.selectFrom('room').select(['id', 'building_id', 'floor_id', 'room_type_id']).where('id', 'in', ids).orderBy('id').forUpdate().execute();
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new ApiFailure(409, 'STALE_VERSION');
}
export async function lockReservation(db: ReservationTransaction, id: string, expectedVersion: number, extraRoomIds: readonly string[] = []) {
  const oldRooms = await db.selectFrom('room_stay').select('room_id').where('reservation_id', '=', id).execute();
  const roomIds = [...new Set([...oldRooms.map((s) => s.room_id), ...extraRoomIds])];
  await lockReservationRooms(db, roomIds);
  const reservation = await db.selectFrom('reservation').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!reservation) throw new ApiFailure(404, 'NOT_FOUND'); requireVersion(reservation.version, expectedVersion);
  const currentRooms = await db.selectFrom('room_stay').select('room_id').where('reservation_id', '=', id).execute();
  if (currentRooms.some((s) => !roomIds.includes(s.room_id))) throw new ApiFailure(409, 'STALE_VERSION');
  return reservation;
}
export async function requireCardsReturned(db: ReservationTransaction, stayIds: readonly string[]) {
  if (!stayIds.length) return;
  const cards = await db.selectFrom('key_card').select(['id', 'room_stay_id', 'room_id']).where('room_stay_id', 'in', [...stayIds]).where('state', 'in', ['ISSUED', 'LOST']).orderBy('id').forUpdate().execute();
  if (cards.length) throw new ApiFailure(409, 'CARD_RETURN_REQUIRED', { cards: cards.map((c) => ({ cardId: c.id, stayId: c.room_stay_id, roomId: c.room_id })) });
}
