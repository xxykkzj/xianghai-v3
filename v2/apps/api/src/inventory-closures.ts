import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Database, ClosureType } from '@hms/db';
import { businessDateAt } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion, type InventoryChange } from './inventory-common.js';
import { activeRoom } from './inventory-read.js';
import { overlaps, type InventoryFactsSource } from './inventory-facts.js';
interface ClosureInput { expectedVersion: number; during: { from: string; to: string }; type: ClosureType; reason: string }
export async function closurePreview(db: Transaction<Database>, facts: InventoryFactsSource, roomId: string, input: ClosureInput) {
  const room = await activeRoom(db, roomId, true); requireVersion(room.version, input.expectedVersion);
  const uses = (await facts(db, [roomId])).get(roomId)?.uses ?? [];
  const today = businessDateAt(new Date()); const nextDay = new Date(`${today}T00:00:00Z`); nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const actualThrough = nextDay.toISOString().slice(0, 10);
  const conflicts = uses.filter((use) => overlaps(input.during.from, input.during.to, use.startDate, use.endDate) || (use.status === 'IN_HOUSE' && use.actualStartDate !== null && use.actualStartDate !== undefined && overlaps(input.during.from, input.during.to, use.actualStartDate, use.actualEndDate ?? actualThrough))).map((use) => ({
    reservationId: use.reservationId, reservationNumber: use.reservationReference, from: use.startDate, to: use.endDate,
    reason: use.status === 'IN_HOUSE' ? '该住宿尚未退房，与停用日期冲突。' : '该订单已预留房间，与停用日期冲突。',
  }));
  return { allowed: conflicts.length === 0, roomId, roomNumber: room.number, expectedVersion: room.version, conflicts };
}
export async function closureDto(db: Transaction<Database>, id: string) {
  const row = await db.selectFrom('room_closure').select(['id', 'room_id', 'version', 'type', 'reason', 'active', 'cancel_reason', sql<string>`lower(during)::text`.as('from'), sql<string>`upper(during)::text`.as('to')]).where('id', '=', id).executeTakeFirst();
  if (!row) throw new ApiFailure(404, 'NOT_FOUND');
  return { id: row.id, roomId: row.room_id, version: row.version, during: { from: row.from, to: row.to }, type: row.type, reason: row.reason, active: row.active, cancelReason: row.cancel_reason };
}
export async function createClosure(db: Transaction<Database>, facts: InventoryFactsSource, roomId: string, input: ClosureInput, actor: string): Promise<InventoryChange> {
  const preview = await closurePreview(db, facts, roomId, input);
  if (!preview.allowed) throw new ApiFailure(409, 'ROOM_CLOSURE_CONFLICT', { roomId, roomNumber: preview.roomNumber, conflicts: preview.conflicts });
  const id = randomUUID();
  await db.insertInto('room_closure').values({ id, room_id: roomId, during: `[${input.during.from},${input.during.to})`, type: input.type, reason: input.reason, created_by: actor, cancelled_by: null, cancel_reason: null }).execute();
  await db.updateTable('room').set({ version: input.expectedVersion + 1, updated_at: new Date() }).where('id', '=', roomId).execute();
  const closure = await closureDto(db, id);
  return { status: 201, body: asJson({ closure, roomVersion: input.expectedVersion + 1 }), entityType: 'room_closure', entityId: id, beforeAfter: asJson({ before: null, after: closure }) };
}
export async function cancelClosure(db: Transaction<Database>, id: string, input: { expectedVersion: number; reason: string }, actor: string): Promise<InventoryChange> {
  const initial = await db.selectFrom('room_closure').select('room_id').where('id', '=', id).executeTakeFirst(); if (!initial) throw new ApiFailure(404, 'NOT_FOUND');
  const room = await activeRoom(db, initial.room_id, true);
  const row = await db.selectFrom('room_closure').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow(); requireVersion(row.version, input.expectedVersion);
  if (!row.active) throw new ApiFailure(409, 'STALE_VERSION');
  if (await db.selectFrom('task').select('id').where('closure_id', '=', id).where('status', 'in', ['PENDING', 'IN_PROGRESS']).executeTakeFirst()) throw new ApiFailure(409, 'TASK_CLOSURE_LINKED', { roomId: room.id });
  const before = await closureDto(db, id);
  await db.updateTable('room_closure').set({ active: false, version: row.version + 1, cancelled_at: new Date(), cancelled_by: actor, cancel_reason: input.reason }).where('id', '=', id).execute();
  await db.updateTable('room').set({ version: room.version + 1, updated_at: new Date() }).where('id', '=', room.id).execute();
  const closure = await closureDto(db, id);
  return { status: 200, body: asJson({ closure, roomVersion: room.version + 1 }), entityType: 'room_closure', entityId: id, beforeAfter: asJson({ before, after: closure }) };
}
