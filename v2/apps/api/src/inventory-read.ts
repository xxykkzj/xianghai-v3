import { sql, type Selectable } from 'kysely';
import type { BuildingTable, FloorTable, RoomTypeTable, RoomTable } from '@hms/db';
import type { Floor } from '@hms/contracts';
import { deriveRoomState, summarizeRoomStates, businessDateAt } from '@hms/domain';
import { ApiFailure } from './errors.js';
import type { InventoryDatabase } from './inventory-common.js';
import { emptyActivity, type InventoryActivity, type InventoryFactsSource } from './inventory-facts.js';
export function buildingDto(row: Selectable<BuildingTable>) { return { id: row.id, name: row.name, keyMode: row.key_mode, version: row.version, archived: row.archived_at !== null }; }
export function typeDto(row: Selectable<RoomTypeTable>) { return { id: row.id, name: row.name, defaultBedCount: row.default_bed_count, genderPolicy: row.gender_policy, referencePriceCents: row.reference_price_cents, version: row.version, archived: row.archived_at !== null }; }
function mapFloor(row: Selectable<FloorTable>, planAsset: Floor['planAsset']): Floor {
  return { id: row.id, buildingId: row.building_id, name: row.name, sortOrder: row.sort_order, planAsset, version: row.version, archived: row.archived_at !== null };
}
export async function floorDto(db: InventoryDatabase, row: Selectable<FloorTable>) {
  const asset = row.plan_asset_id ? await db.selectFrom('plan_asset').select(['id', 'width', 'height']).where('id', '=', row.plan_asset_id).executeTakeFirst() : undefined;
  return mapFloor(row, asset ?? null);
}
export async function buildingFloors(db: InventoryDatabase, buildingId: string) {
  const rows = await db.selectFrom('floor').leftJoin('plan_asset', 'plan_asset.id', 'floor.plan_asset_id')
    .selectAll('floor').select(['plan_asset.id as asset_id', 'plan_asset.width as asset_width', 'plan_asset.height as asset_height'])
    .where('floor.building_id', '=', buildingId).where('floor.archived_at', 'is', null)
    .orderBy('floor.sort_order').orderBy('floor.name').execute();
  return rows.map((row) => mapFloor(row, row.asset_id !== null && row.asset_width !== null && row.asset_height !== null
    ? { id: row.asset_id, width: row.asset_width, height: row.asset_height } : null));
}
export async function activeRoom(db: InventoryDatabase, id: string, lock = false) {
  let query = db.selectFrom('room').selectAll().where('id', '=', id).where('archived_at', 'is', null);
  if (lock) query = query.forUpdate();
  const room = await query.executeTakeFirst(); if (!room) throw new ApiFailure(404, 'NOT_FOUND'); return room;
}
export async function roomClosures(db: InventoryDatabase, ids: readonly string[], date?: string) {
  if (!ids.length) return [];
  let query = db.selectFrom('room_closure').select(['id', 'room_id', 'version', 'type', 'reason', 'active', 'cancel_reason',
    sql<string>`lower(during)::text`.as('start_date'), sql<string>`upper(during)::text`.as('end_date')]).where('room_id', 'in', [...ids]);
  if (date) query = query.where('active', '=', true).where(sql<boolean>`during @> ${date}::date`);
  return query.orderBy('created_at').orderBy('id').execute();
}
function mapState(row: Pick<Selectable<RoomTable>, 'kind'>, beds: number, closures: Awaited<ReturnType<typeof roomClosures>>, activity: InventoryActivity, date: string, asOf: Date) {
  return deriveRoomState({ kind: row.kind, bedCount: beds,
    closures: closures.map((c) => ({ from: c.start_date, to: c.end_date, active: c.active })),
    occupancies: date <= businessDateAt(asOf) && activity.actualOccupancies ? activity.actualOccupancies : activity.uses.filter((u) => u.status === 'IN_HOUSE').map((u) => ({ from: date <= businessDateAt(asOf) ? u.actualStartDate ?? u.startDate : u.startDate, to: date <= businessDateAt(asOf) && u.actualStartDate ? u.actualEndDate ?? null : u.endDate, people: u.people, occupiedBeds: u.occupiedBeds, heldBeds: u.heldBeds, unknownReason: u.unknownReason })),
    reservations: activity.uses.filter((u) => u.status === 'RESERVED' && u.endDate !== null).map((u) => ({ from: u.startDate, to: u.endDate!, active: true, heldBeds: u.heldBeds })),
    cleaning: activity.cleaning, verificationReasons: activity.verificationReasons, maintenance: activity.maintenance ?? [] }, date, { asOf: asOf.toISOString() });
}
export async function roomOptions(db: InventoryDatabase, facts: InventoryFactsSource, date: string) {
  // 房态还要看次日预留，按两天取事实，避免加载全楼历次住宿。
  const end = new Date(date + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() + 2);
  if (end.getUTCFullYear() > 9999) throw new ApiFailure(400, 'VALIDATION_ERROR');
  const asOf = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  const rows = await db.selectFrom('room as r')
    .innerJoin('building as b', 'b.id', 'r.building_id').innerJoin('floor as f', 'f.id', 'r.floor_id')
    .leftJoin('room_type as t', 't.id', 'r.room_type_id')
    .leftJoin('bed', join => join.onRef('bed.room_id', '=', 'r.id').on('bed.active', '=', true))
    .select(['r.id', 'r.kind', 'r.number', 'r.gender_policy', 'b.name as buildingName', 't.gender_policy as typeGender',
      sql<number>`count(bed.id)::int`.as('beds')])
    .where('r.kind', '=', 'GUEST').where('r.archived_at', 'is', null)
    .where('b.archived_at', 'is', null).where('f.archived_at', 'is', null)
    .groupBy(['r.id', 'b.name', 't.gender_policy']).execute();
  const ids = rows.map(row => row.id);
  const [closures, activities] = await Promise.all([
    roomClosures(db, ids, date), facts(db, ids, { from: date, to: end.toISOString().slice(0, 10), maxRows: 20000 }),
  ]);
  const byRoom = new Map<string, Array<(typeof closures)[number]>>();
  for (const closure of closures) {
    const group = byRoom.get(closure.room_id);
    if (group) group.push(closure);
    else byRoom.set(closure.room_id, [closure]);
  }
  return { rooms: rows.map(row => {
    const { baseState, needsVerification } = mapState(row, row.beds, byRoom.get(row.id) ?? [], activities.get(row.id) ?? emptyActivity(), date, asOf);
    return { roomId: row.id, roomNumber: row.number, buildingName: row.buildingName,
      genderPolicy: row.gender_policy ?? row.typeGender ?? 'ANY', state: { baseState, needsVerification } };
  }) };
}
function summary(row: Selectable<RoomTable>, bedCount: number, state: ReturnType<typeof deriveRoomState>) {
  return { id: row.id, version: row.version, archived: row.archived_at !== null, buildingId: row.building_id, floorId: row.floor_id, roomTypeId: row.room_type_id, number: row.number, kind: row.kind, tags: row.tags,
    position: row.map_x === null ? null : { x: row.map_x, y: row.map_y, width: row.map_width, height: row.map_height }, bedCount, state };
}
export async function roomDetail(db: InventoryDatabase, facts: InventoryFactsSource, id: string, date?: string) {
  const asOf = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  const row = await db.selectFrom('room').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw new ApiFailure(404, 'NOT_FOUND');
  const beds = await db.selectFrom('bed').select(['id', 'label']).where('room_id', '=', id).where('active', '=', true).orderBy('created_at').orderBy('id').execute();
  const closures = await roomClosures(db, [id]);
  const activity = (await facts(db, [id])).get(id) ?? emptyActivity();
  const roomType = row.room_type_id ? await db.selectFrom('room_type').select('gender_policy').where('id', '=', row.room_type_id).executeTakeFirst() : undefined;
  return { ...summary(row, beds.length, mapState(row, beds.length, closures, activity, date ?? businessDateAt(asOf), asOf)), beds,
    lockCode: row.lock_code, genderPolicyOverride: row.gender_policy, effectiveGenderPolicy: row.gender_policy ?? roomType?.gender_policy ?? 'ANY',
    closures: closures.map((c) => ({ id: c.id, roomId: c.room_id, version: c.version, during: { from: c.start_date, to: c.end_date }, type: c.type, reason: c.reason, active: c.active, cancelReason: c.cancel_reason })), version: row.version, archived: row.archived_at !== null };
}
export async function floorRooms(db: InventoryDatabase, facts: InventoryFactsSource, id: string, date: string) {
  const asOf = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  const floor = await db.selectFrom('floor').selectAll().where('id', '=', id).where('archived_at', 'is', null).executeTakeFirst();
  if (!floor) throw new ApiFailure(404, 'NOT_FOUND');
  const rows = await db.selectFrom('room').leftJoin('room_type', 'room_type.id', 'room.room_type_id')
    .selectAll('room').select('room_type.gender_policy as typeGender')
    .where('room.floor_id', '=', id).where('room.archived_at', 'is', null).orderBy('room.number').execute();
  const ids = rows.map((row) => row.id);
  const [beds, closures, activities] = await Promise.all([
    ids.length ? db.selectFrom('bed').select(['room_id']).where('room_id', 'in', ids).where('active', '=', true).execute() : [], roomClosures(db, ids), facts(db, ids),
  ]);
  const rooms = rows.map(row => {
    const count = beds.filter(b => b.room_id === row.id).length;
    const state = mapState(row, count, closures.filter(c => c.room_id === row.id), activities.get(row.id) ?? emptyActivity(), date, asOf);
    return { ...summary(row, count, state), effectiveGenderPolicy: row.gender_policy ?? row.typeGender ?? 'ANY' };
  });
  return { floor: await floorDto(db, floor), query: { floorId: id, businessDate: date }, generatedAt: new Date().toISOString(), rooms, totals: summarizeRoomStates(rooms) };
}
