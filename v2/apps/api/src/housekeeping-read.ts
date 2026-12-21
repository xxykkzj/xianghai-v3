import { sql, type Selectable } from 'kysely';
import type { TaskTable } from '@hms/db';
import { capabilitiesForRoles, TaskSummarySchema, TaskResponseSchema, TaskPageSchema, TaskOptionsSchema, type Capability, type TaskAction, type TaskQuery } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';
import type { InventoryDatabase } from './inventory-common.js';
import type { InventoryFactsSource } from './inventory-facts.js';
import { roomDetail } from './inventory-read.js';
import type { TaskActor } from './task-authorization.js';
import { ApiFailure } from './errors.js';
export type TaskRow = Selectable<TaskTable>;
export const completionCapability = (type: TaskRow['type']): Capability => type === 'CLEANING' ? 'tasks.cleaning.complete' : type === 'INSPECTION' ? 'tasks.inspection.complete' : 'tasks.maintenance.complete';
export function requireTaskCapability(actor: TaskActor, capability: Capability) { if (!actor.capabilities.includes(capability)) throw new ApiFailure(403, 'FORBIDDEN'); }
export async function roomOccupied(db: InventoryDatabase, roomId: string) {
  return !!await db.selectFrom('room_stay').select('id').where('room_id', '=', roomId).where('status', '=', 'IN_HOUSE').executeTakeFirst();
}
async function taskSummary(db: InventoryDatabase, row: TaskRow, actor: TaskActor) {
  const room = await db.selectFrom('room as r').innerJoin('building as b', 'b.id', 'r.building_id').innerJoin('floor as f', 'f.id', 'r.floor_id')
    .select(['r.id', 'r.number', 'r.building_id', 'b.name as building_name', 'r.floor_id', 'f.name as floor_name']).where('r.id', '=', row.room_id).executeTakeFirstOrThrow();
  const staffIds = [...new Set([row.assignee_id, row.completed_by].filter((id): id is string => id !== null))];
  const staff = staffIds.length ? await db.selectFrom('staff').select(['id', 'name']).where('id', 'in', staffIds).execute() : [];
  const safeStaff = (id: string | null) => { const value = staff.find(s => s.id === id); return value ? { id: value.id, name: redactSensitiveText(value.name) } : null; };
  const occupied = row.type === 'CLEANING' && await roomOccupied(db, row.room_id);
  return TaskSummarySchema.parse({ id: row.id, version: row.version, type: row.type, status: row.status, description: redactSensitiveText(row.description),
    room: { id: room.id, number: redactSensitiveText(room.number), buildingId: room.building_id, buildingName: redactSensitiveText(room.building_name), floorId: room.floor_id, floorName: redactSensitiveText(room.floor_name) },
    assignee: safeStaff(row.assignee_id), createdAt: row.created_at.toISOString(), completedAt: row.completed_at?.toISOString() ?? null, completedBy: safeStaff(row.completed_by), ...taskAvailability(row, actor, occupied) });
}
export function taskAvailability(row: Pick<TaskRow, 'type' | 'status' | 'assignee_id' | 'closure_id'>,
  actor: Pick<TaskActor, 'audience' | 'capabilities' | 'id'>, occupied: boolean) {
  const actions: TaskAction[] = [], blocked: { code: string; message: string }[] = [];
  const open = row.status === 'PENDING' || row.status === 'IN_PROGRESS';
  const own = row.assignee_id === null || row.assignee_id === actor.id;
  const canAssign = actor.audience === 'WEB' && actor.capabilities.includes('tasks.manage');
  if (open && !(actor.audience === 'MINIPROGRAM' && row.type === 'MAINTENANCE')) {
    if (!own && !canAssign) blocked.push({ code: 'TASK_ASSIGNED_TO_OTHER', message: '任务已分配给其他员工，请先联系前台调整。' });
    if (occupied) blocked.push({ code: 'TASK_ROOM_OCCUPIED', message: '房间仍有住客，暂不能开始或完成清扫。' });
    if (own && row.status === 'PENDING' && actor.capabilities.includes('tasks.claim')) actions.push('CLAIM');
    if (own && !occupied && row.status === 'PENDING' && actor.capabilities.includes('tasks.start')) actions.push('START');
    if (own && !occupied && actor.capabilities.includes(completionCapability(row.type))) actions.push('COMPLETE');
    if (canAssign) {
      actions.push('ASSIGN');
      if (row.type !== 'CLEANING' && row.closure_id === null) actions.push('CANCEL');
    }
  }
  return { allowedActions: actions, blockedReasons: blocked };
}
export async function taskResponse(db: InventoryDatabase, facts: InventoryFactsSource, id: string, actor: TaskActor) {
  const row = await db.selectFrom('task').selectAll().where('id', '=', id).executeTakeFirst(); if (!row) throw new ApiFailure(404, 'NOT_FOUND');
  return TaskResponseSchema.parse({ task: await taskSummary(db, row, actor), roomState: (await roomDetail(db, facts, row.room_id)).state });
}
export async function taskPage(db: InventoryDatabase, actor: TaskActor, input: TaskQuery) {
  let query = db.selectFrom('task as t').innerJoin('room as r', 'r.id', 't.room_id').selectAll('t');
  if (input.buildingId) query = query.where('r.building_id', '=', input.buildingId);
  if (input.floorId) query = query.where('r.floor_id', '=', input.floorId);
  if (input.type) query = query.where('t.type', '=', input.type);
  query = input.status ? query.where('t.status', '=', input.status) : query.where('t.status', 'in', ['PENDING', 'IN_PROGRESS']);
  if (input.after) query = query.where('t.id', '>', input.after);
  const rows = await query.orderBy('t.id').limit(101).execute();
  const selected = rows.slice(0, 100);
  return TaskPageSchema.parse({ tasks: await Promise.all(selected.map(row => taskSummary(db, row, actor))), nextCursor: rows.length > 100 ? selected.at(-1)!.id : null, generatedAt: new Date().toISOString() });
}
export async function taskOptions(db: InventoryDatabase, actor: TaskActor) {
  const buildings = await db.selectFrom('building').select(['id', 'name']).where('archived_at', 'is', null).orderBy('name').execute();
  const floors = await db.selectFrom('floor').select(['id', 'name', 'building_id']).where('archived_at', 'is', null).orderBy('sort_order').orderBy('name').execute();
  const assignees = actor.audience === 'WEB' ? await db.selectFrom('staff as s').select(['s.id', 's.name']).where('s.status', '=', 'ACTIVE')
    .where(sql<boolean>`exists(select 1 from staff_role sr where sr.staff_id=s.id and sr.role in ('ADMIN','FRONT_DESK','HOUSEKEEPING'))`).orderBy('s.name').execute() : [];
  return TaskOptionsSchema.parse({ buildings: buildings.map(b => ({ id: b.id, name: redactSensitiveText(b.name), floors: floors.filter(f => f.building_id === b.id).map(f => ({ id: f.id, name: redactSensitiveText(f.name) })) })), assignees: assignees.map(s => ({ id: s.id, name: redactSensitiveText(s.name) })) });
}
export async function requireEligibleAssignee(db: InventoryDatabase, id: string) {
  const row = await db.selectFrom('staff').select('status').where('id', '=', id).executeTakeFirst();
  const roles = await db.selectFrom('staff_role').select('role').where('staff_id', '=', id).execute();
  if (row?.status !== 'ACTIVE' || !capabilitiesForRoles(roles.map(r => r.role)).includes('tasks.read')) throw new ApiFailure(409, 'TASK_ASSIGNED_TO_OTHER');
}
