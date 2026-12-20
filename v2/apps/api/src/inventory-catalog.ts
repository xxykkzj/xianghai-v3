import { randomUUID } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { Database, GenderPolicy, KeyMode, RoomKind } from '@hms/db';
import { businessDateAt } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion, type InventoryChange, type InventoryDatabase } from './inventory-common.js';
import { buildingDto, floorDto, typeDto, activeRoom, roomDetail } from './inventory-read.js';
import { type InventoryFactsSource, type InventoryUse, emptyActivity } from './inventory-facts.js';
type Tx = Transaction<Database>;
type Catalog = 'building' | 'floor' | 'room_type' | 'room';
export async function lockCatalog(db: Tx, table: Catalog, ids: readonly string[]) {
  if (!ids.length) return;
  await db.selectFrom(table).select('id').where('id', 'in', [...new Set(ids)].sort()).orderBy('id').forUpdate().execute();
}
async function existing(db: InventoryDatabase, table: Catalog, id: string) {
  const row = await db.selectFrom(table).select(['id', 'version', 'archived_at']).where('id', '=', id).executeTakeFirst();
  if (!row || row.archived_at !== null) throw new ApiFailure(404, 'NOT_FOUND'); return row;
}
function change(status: number, body: unknown, entityType: string, id: string, before: unknown, after: unknown): InventoryChange {
  return { status, body: asJson(body), entityType, entityId: id, beforeAfter: asJson({ before, after }) };
}
export async function saveBuilding(db: Tx, input: { name: string; keyMode: KeyMode; expectedVersion?: number }, id?: string) {
  if (id) {
    await lockCatalog(db, 'building', [id]); const before = await db.selectFrom('building').selectAll().where('id', '=', id).executeTakeFirst();
    if (!before || before.archived_at) throw new ApiFailure(404, 'NOT_FOUND'); requireVersion(before.version, input.expectedVersion ?? 0);
    const rooms = await db.selectFrom('room').select(['id', 'kind', 'lock_code', 'archived_at']).where('building_id', '=', id).orderBy('id').forUpdate().execute();
    if (input.keyMode === 'DEVICE' && rooms.some(room => room.kind === 'GUEST' && room.archived_at === null && !room.lock_code?.trim())) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', { field: 'keyMode', reason: '请先为本楼栋每间未归档客房填写门锁代号。' });
    }
    // Switching away cancels only unclaimed work. Physical or uncertain results remain intact.
    const cancelled = input.keyMode !== 'DEVICE' && rooms.length ? await db.updateTable('device_command').set({ state: 'FAILED', finished_at: new Date(), business_state: 'NO_CHANGE', business_error: 'CARD_MODE_UNAVAILABLE', business_applied_at: new Date() }).where('room_id', 'in', rooms.map(room => room.id)).where('state', '=', 'PENDING').where('kind', 'in', ['ISSUE', 'DISABLE', 'CHECKOUT']).returning('id').execute() : [];
    const row = await db.updateTable('building').set({ name: input.name, key_mode: input.keyMode, version: before.version + 1, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    return change(200, { building: buildingDto(row) }, 'building', id, buildingDto(before), { ...buildingDto(row), cancelledCommandIds: cancelled.map(command => command.id) });
  }
  if (input.keyMode === 'DEVICE') throw new ApiFailure(400, 'VALIDATION_ERROR', { field: 'keyMode', reason: '设备模式须先完成门锁代号及设备配置。' });
  const row = await db.insertInto('building').values({ id: randomUUID(), name: input.name, key_mode: input.keyMode }).returningAll().executeTakeFirstOrThrow();
  return change(201, { building: buildingDto(row) }, 'building', row.id, null, buildingDto(row));
}
export async function saveFloor(db: Tx, input: { buildingId: string; name: string; sortOrder: number; expectedVersion?: number }, id?: string) {
  const before = id ? await db.selectFrom('floor').selectAll().where('id', '=', id).executeTakeFirst() : undefined;
  await lockCatalog(db, 'building', [input.buildingId, ...(before ? [before.building_id] : [])]); await existing(db, 'building', input.buildingId);
  if (id) {
    await lockCatalog(db, 'floor', [id]); const current = await existing(db, 'floor', id); requireVersion(current.version, input.expectedVersion ?? 0);
    if (before?.building_id !== input.buildingId) throw new ApiFailure(409, 'ROOM_IN_USE', { reason: '已有楼层不能迁到另一楼栋，请新建楼层。' });
    const row = await db.updateTable('floor').set({ name: input.name, sort_order: input.sortOrder, version: current.version + 1, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    return change(200, { floor: await floorDto(db, row) }, 'floor', id, before ? await floorDto(db, before) : null, await floorDto(db, row));
  }
  const row = await db.insertInto('floor').values({ id: randomUUID(), building_id: input.buildingId, name: input.name, sort_order: input.sortOrder, plan_asset_id: null }).returningAll().executeTakeFirstOrThrow();
  return change(201, { floor: await floorDto(db, row) }, 'floor', row.id, null, await floorDto(db, row));
}
export function currentUses(uses: readonly InventoryUse[]) { const today = businessDateAt(new Date()); return uses.filter((u) => u.status === 'IN_HOUSE' || u.endDate === null || u.endDate > today); }
export function checkGender(uses: readonly InventoryUse[], policy: GenderPolicy) {
  const conflicts = currentUses(uses).filter((u) => policy !== 'ANY' && u.gender !== policy);
  if (conflicts.length) throw new ApiFailure(409, 'ROOM_GENDER_CONFLICT', { conflicts: conflicts.map((u) => ({ reservationId: u.reservationId, reservationReference: u.reservationReference, startDate: u.startDate, endDate: u.endDate })) });
}
export async function saveRoomType(db: Tx, facts: InventoryFactsSource, input: { name: string; defaultBedCount: number; genderPolicy: GenderPolicy; referencePriceCents: number | null; expectedVersion?: number }, id?: string) {
  const values = { name: input.name, default_bed_count: input.defaultBedCount, gender_policy: input.genderPolicy, reference_price_cents: input.referencePriceCents };
  if (id) {
    await lockCatalog(db, 'room_type', [id]); const before = await db.selectFrom('room_type').selectAll().where('id', '=', id).executeTakeFirst();
    if (!before || before.archived_at) throw new ApiFailure(404, 'NOT_FOUND'); requireVersion(before.version, input.expectedVersion ?? 0);
    const rooms = await db.selectFrom('room').select(['id', 'gender_policy']).where('room_type_id', '=', id).where('archived_at', 'is', null).orderBy('id').forUpdate().execute();
    const activities = await facts(db, rooms.map((r) => r.id));
    for (const room of rooms) checkGender(activities.get(room.id)?.uses ?? [], room.gender_policy ?? input.genderPolicy);
    const row = await db.updateTable('room_type').set({ ...values, version: before.version + 1, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    return change(200, { roomType: typeDto(row) }, 'room_type', id, typeDto(before), typeDto(row));
  }
  const row = await db.insertInto('room_type').values({ id: randomUUID(), ...values }).returningAll().executeTakeFirstOrThrow();
  return change(201, { roomType: typeDto(row) }, 'room_type', row.id, null, typeDto(row));
}
export interface RoomInput {
  buildingId: string; floorId: string; roomTypeId: string | null; number: string; kind: RoomKind;
  genderPolicyOverride: GenderPolicy | null; lockCode: string | null; tags: string[];
  position: { x: number; y: number; width: number; height: number } | null; expectedVersion?: number;
}
export async function saveRoom(db: Tx, facts: InventoryFactsSource, input: RoomInput, id?: string, initialBedLabels?: string[]) {
  const before = id ? await db.selectFrom('room').selectAll().where('id', '=', id).executeTakeFirst() : undefined;
  await lockCatalog(db, 'building', [input.buildingId, ...(before ? [before.building_id] : [])]); await existing(db, 'building', input.buildingId);
  const buildingMode = await db.selectFrom('building').select('key_mode').where('id', '=', input.buildingId).executeTakeFirstOrThrow();
  if (buildingMode.key_mode === 'DEVICE' && input.kind === 'GUEST' && !input.lockCode?.trim()) throw new ApiFailure(400, 'VALIDATION_ERROR', { field: 'lockCode', reason: '设备模式下客房必须填写门锁代号。' });
  await lockCatalog(db, 'floor', [input.floorId, ...(before ? [before.floor_id] : [])]);
  const floor = await db.selectFrom('floor').selectAll().where('id', '=', input.floorId).where('archived_at', 'is', null).executeTakeFirst();
  if (!floor || floor.building_id !== input.buildingId) throw new ApiFailure(400, 'VALIDATION_ERROR', { field: 'floorId' });
  const typeIds = [input.roomTypeId, before?.room_type_id].filter((v): v is string => typeof v === 'string');
  await lockCatalog(db, 'room_type', typeIds);
  const roomType = input.roomTypeId ? await db.selectFrom('room_type').selectAll().where('id', '=', input.roomTypeId).where('archived_at', 'is', null).executeTakeFirst() : undefined;
  if (input.kind === 'GUEST' && !roomType) throw new ApiFailure(400, 'VALIDATION_ERROR', { field: 'roomTypeId' });
  if (input.kind === 'UTILITY' && (input.roomTypeId || input.genderPolicyOverride || initialBedLabels?.length)) throw new ApiFailure(400, 'UTILITY_NOT_LODGING');
  const values = { building_id: input.buildingId, floor_id: input.floorId, room_type_id: input.roomTypeId, number: input.number, kind: input.kind, gender_policy: input.genderPolicyOverride,
    lock_code: input.lockCode, tags: input.tags, map_x: input.position?.x ?? null, map_y: input.position?.y ?? null, map_width: input.position?.width ?? null, map_height: input.position?.height ?? null };
  const roomId = id ?? randomUUID();
  let previous: unknown = null;
  if (id) {
    const current = await activeRoom(db, id, true); requireVersion(current.version, input.expectedVersion ?? 0);
    previous = await roomDetail(db, facts, id);
    const uses = currentUses((await facts(db, [id])).get(id)?.uses ?? []);
    if (uses.length && (current.kind !== input.kind || current.building_id !== input.buildingId || current.floor_id !== input.floorId)) throw new ApiFailure(409, 'ROOM_IN_USE');
    checkGender(uses, input.genderPolicyOverride ?? roomType?.gender_policy ?? 'ANY');
    if (current.kind !== input.kind) {
      await db.updateTable('bed').set({ active: false }).where('room_id', '=', id).where('active', '=', true).execute();
      if (input.kind === 'GUEST') await db.insertInto('bed').values(Array.from({ length: roomType?.default_bed_count ?? 0 }, (_, i) => ({ id: randomUUID(), room_id: id, label: `${i + 1}号床` }))).execute();
    }
    await db.updateTable('room').set({ ...values, version: current.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  } else {
    await db.insertInto('room').values({ id: roomId, ...values }).execute();
    if (input.kind === 'GUEST') {
      const labels = initialBedLabels ?? Array.from({ length: roomType?.default_bed_count ?? 0 }, (_, i) => `${i + 1}号床`);
      if (!labels.length) throw new ApiFailure(400, 'VALIDATION_ERROR');
      await db.insertInto('bed').values(labels.map((label) => ({ id: randomUUID(), room_id: roomId, label }))).execute();
    }
  }
  const after = await roomDetail(db, facts, roomId);
  return change(id ? 200 : 201, { room: after }, 'room', roomId, previous, after);
}
export async function saveBeds(db: Tx, facts: InventoryFactsSource, id: string, input: { expectedVersion: number; beds: { id?: string | undefined; label: string }[] }) {
  const room = await activeRoom(db, id, true); requireVersion(room.version, input.expectedVersion);
  if (room.kind === 'UTILITY') throw new ApiFailure(400, 'UTILITY_NOT_LODGING');
  const before = await roomDetail(db, facts, id);
  const oldBeds = await db.selectFrom('bed').selectAll().where('room_id', '=', id).orderBy('id').forUpdate().execute();
  const requested = new Set(input.beds.flatMap((b) => b.id ? [b.id] : []));
  if (input.beds.some((bed) => bed.id && !oldBeds.some((old) => old.id === bed.id && old.active))) throw new ApiFailure(400, 'VALIDATION_ERROR', { field: 'beds' });
  const removed = oldBeds.filter((bed) => bed.active && !requested.has(bed.id));
  const uses = currentUses((await facts(db, [id])).get(id)?.uses ?? []);
  const affected = uses.filter((use) => removed.some((bed) => use.bedIds.includes(bed.id)) || use.heldBeds > input.beds.length);
  if (affected.length) throw new ApiFailure(409, 'BED_IN_USE', { conflicts: affected.map((u) => ({ reservationId: u.reservationId, reservationReference: u.reservationReference, startDate: u.startDate, endDate: u.endDate })) });
  // Labels are unique among active beds; release retained labels before a swap, keeping identities stable.
  for (const bed of oldBeds.filter((b) => b.active)) await db.updateTable('bed').set({ active: false }).where('id', '=', bed.id).execute();
  for (const bed of input.beds) {
    if (bed.id) await db.updateTable('bed').set({ label: bed.label, active: true }).where('id', '=', bed.id).execute();
    else await db.insertInto('bed').values({ id: randomUUID(), room_id: id, label: bed.label }).execute();
  }
  await db.updateTable('room').set({ version: room.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  const exclusive = await db.selectFrom('room_stay').select(['id', 'during']).where('room_id', '=', id).where('active', '=', true).where('exclusive', '=', true).execute();
  const activeBeds = await db.selectFrom('bed').select('id').where('room_id', '=', id).where('active', '=', true).execute();
  const holds = await db.selectFrom('bed_hold').select(['room_stay_id', 'bed_id']).where('room_id', '=', id).where('active', '=', true).execute();
  const additions = exclusive.flatMap((stay) => activeBeds.filter((bed) => !holds.some((h) => h.room_stay_id === stay.id && h.bed_id === bed.id)).map((bed) => ({ id: randomUUID(), room_stay_id: stay.id, room_id: id, bed_id: bed.id, occupant_id: null, during: stay.during, active: true })));
  if (additions.length) await db.insertInto('bed_hold').values(additions).execute();
  const after = await roomDetail(db, facts, id); return change(200, { room: after }, 'room', id, before, after);
}
export async function archiveCatalog(db: Tx, facts: InventoryFactsSource, table: Catalog, id: string, version: number) {
  await lockCatalog(db, table, [id]); const row = await existing(db, table, id); requireVersion(row.version, version);
  let referenced = false;
  if (table === 'building') referenced = Boolean(await db.selectFrom('floor').select('id').where('building_id', '=', id).where('archived_at', 'is', null).executeTakeFirst());
  if (table === 'floor') referenced = Boolean(await db.selectFrom('room').select('id').where('floor_id', '=', id).where('archived_at', 'is', null).executeTakeFirst());
  if (table === 'room_type') referenced = Boolean(await db.selectFrom('room').select('id').where('room_type_id', '=', id).where('archived_at', 'is', null).executeTakeFirst());
  if (table === 'room') referenced = currentUses(((await facts(db, [id])).get(id) ?? emptyActivity()).uses).length > 0;
  if (referenced) throw new ApiFailure(409, 'ROOM_IN_USE');
  await db.updateTable(table).set({ archived_at: new Date(), version: row.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
  let body: unknown;
  if (table === 'building') body = { building: buildingDto(await db.selectFrom('building').selectAll().where('id', '=', id).executeTakeFirstOrThrow()) };
  else if (table === 'floor') body = { floor: await floorDto(db, await db.selectFrom('floor').selectAll().where('id', '=', id).executeTakeFirstOrThrow()) };
  else if (table === 'room_type') body = { roomType: typeDto(await db.selectFrom('room_type').selectAll().where('id', '=', id).executeTakeFirstOrThrow()) };
  else body = { room: await roomDetail(db, facts, id) };
  return change(200, body, table, id, { archived: false }, { archived: true });
}
