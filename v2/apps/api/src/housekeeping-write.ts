import { createHash, randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import type { FastifyRequest } from 'fastify';
import { createApiError, TaskOperationReceiptSchema, type Capability, type TaskCreate, type TaskVersion, type TaskAssign, type TaskCancel, type ErrorCode } from '@hms/contracts';
import type { Database } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import type { InventoryFactsSource } from './inventory-facts.js';
import { activeRoom } from './inventory-read.js';
import { closurePreview } from './inventory-closures.js';
import { idempotent, type Outcome } from './mutations.js';
import { initialTaskActor, authenticateTaskActor, type TaskActor } from './task-authorization.js';
import { completionCapability, requireTaskCapability, requireEligibleAssignee, roomOccupied, taskResponse, type TaskRow } from './housekeeping-read.js';
export type TaskOperation = 'create' | 'claim' | 'start' | 'complete' | 'assign' | 'cancel';
const scope = (actor: TaskActor) => createHash('sha256').update(JSON.stringify([actor.id, actor.audience, actor.audience === 'MINIPROGRAM' ? actor.bindingId : null])).digest('hex').slice(0, 24);
const namespace = (actor: TaskActor, operation: TaskOperation | 'abandoned', id?: string) => `task.${scope(actor)}.${operation}${id ? `:${id}` : ''}`;
const capability = (operation: TaskOperation, task?: TaskRow): Capability => operation === 'create' || operation === 'assign' || operation === 'cancel' ? 'tasks.manage' : operation === 'claim' ? 'tasks.claim' : operation === 'start' ? 'tasks.start' : completionCapability(task!.type);
function authorize(actor: TaskActor, operation: TaskOperation, task?: TaskRow) {
  requireTaskCapability(actor, capability(operation, task));
  if (actor.audience === 'MINIPROGRAM' && (['create', 'assign', 'cancel'].includes(operation) || task?.type === 'MAINTENANCE')) throw new ApiFailure(403, 'FORBIDDEN');
}
function taskFailure(error: unknown): ApiFailure | undefined {
  if (error instanceof ApiFailure) return error;
  if (!error || typeof error !== 'object' || !('code' in error)) return;
  if (error.code === '23514') {
    const message = 'message' in error ? String(error.message) : '';
    const known: ErrorCode[] = ['TASK_ROOM_OCCUPIED', 'TASK_MAINTENANCE_BLOCKED', 'TASK_CLOSURE_LINKED', 'TASK_CANCEL_FORBIDDEN'];
    const code = known.find(value => message.includes(value));
    if (code) return new ApiFailure(409, code);
    if (message.includes('CLEANING_ROOM_OCCUPIED')) return new ApiFailure(409, 'TASK_ROOM_OCCUPIED');
    return new ApiFailure(409, 'TASK_STATE_CONFLICT');
  }
  if (error.code === '23505' || error.code === '23503' || error.code === '23P01') return new ApiFailure(409, 'TASK_STATE_CONFLICT');
  return;
}
async function lockTask(db: Transaction<Database>, id: string, expected: number) {
  const first = await db.selectFrom('task').select('room_id').where('id', '=', id).executeTakeFirst(); if (!first) throw new ApiFailure(404, 'NOT_FOUND');
  await db.selectFrom('room').select('id').where('id', '=', first.room_id).forUpdate().execute();
  const task = await db.selectFrom('task').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
  requireVersion(task.version, expected);
  if (task.status !== 'PENDING' && task.status !== 'IN_PROGRESS') throw new ApiFailure(409, 'TASK_STATE_CONFLICT', { taskId: id });
  return task;
}
export async function writeTask(runtime: Runtime, facts: InventoryFactsSource, request: FastifyRequest, operation: TaskOperation,
  input: TaskCreate | TaskVersion | TaskAssign | TaskCancel, id?: string): Promise<Outcome> {
  const initial = initialTaskActor(request), key = request.headers['idempotency-key'];
  if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
  return runtime.db.transaction().execute(async db => {
    const target = operation === 'assign' && 'assigneeId' in input ? input.assigneeId : null;
    await db.selectFrom('staff').select('id').where('id', 'in', [...new Set([initial.id, ...(target ? [target] : [])])].sort()).orderBy('id').forUpdate().execute();
    const actor = await authenticateTaskActor(db, request);
    const existing = id ? await db.selectFrom('task').selectAll().where('id', '=', id).executeTakeFirst() : undefined;
    if (id && !existing) throw new ApiFailure(404, 'NOT_FOUND');
    authorize(actor, operation, existing);
    if (id && actor.audience === 'MINIPROGRAM') {
      const sealed = await db.selectFrom('idempotency').select(['response', 'status_code']).where('actor_id', '=', actor.id).where('key', '=', key).where('operation', '=', namespace(actor, 'abandoned', id)).executeTakeFirst();
      if (sealed) return { status: sealed.status_code, body: sealed.response };
    }
    return idempotent(db, actor.id, namespace(actor, operation, id), key, input, async () => {
      await sql`savepoint housekeeping_write`.execute(db);
      try {
        const taskId = operation === 'create' ? await createTask(db, facts, actor, input as TaskCreate) : await changeTask(db, actor, operation, id!, input as TaskVersion | TaskAssign | TaskCancel);
        const body = asJson(await taskResponse(db, facts, taskId, actor));
        await db.insertInto('audit_event').values({ actor_id: actor.id, action: `task.${operation}`, entity_type: 'task', entity_id: taskId,
          before_after: { taskId, operation, audience: actor.audience, ...(operation === 'cancel' && 'reason' in input ? { reason: input.reason } : {}) }, request_id: request.id }).execute();
        const eventId = randomUUID();
        await db.insertInto('outbox').values({ id: eventId, topic: `task.${operation}`, payload: { taskId, operationKey: key, text: '房间任务已更新，请刷新任务列表核对。' }, last_error: null, completed_at: null }).execute();
        if (!await runtime.boss.send(runtime.outboxQueue, { eventId }, { db: fromKysely(db) })) throw new Error('OUTBOX_ENQUEUE_FAILED');
        await sql`set constraints all immediate`.execute(db);
        await sql`release savepoint housekeeping_write`.execute(db);
        return { status: operation === 'create' ? 201 : 200, body };
      } catch (error) {
        const failure = taskFailure(error); if (!failure) throw error;
        await sql`rollback to savepoint housekeeping_write`.execute(db); await sql`release savepoint housekeeping_write`.execute(db);
        const details: Record<string, string> = {};
        for (const field of ['taskId', 'roomId']) if (typeof failure.details?.[field] === 'string') details[field] = failure.details[field] as string;
        return { status: failure.status, body: asJson(createApiError(failure.code, request.id, Object.keys(details).length ? details : undefined)) };
      }
    });
  });
}
async function createTask(db: Transaction<Database>, facts: InventoryFactsSource, actor: TaskActor, input: TaskCreate) {
  const room = await activeRoom(db, input.roomId, true); requireVersion(room.version, input.expectedRoomVersion);
  let closureId: string | null = null;
  if (input.closure) {
    const preview = await closurePreview(db, facts, room.id, { expectedVersion: room.version, type: 'MAINTENANCE', ...input.closure });
    if (!preview.allowed) throw new ApiFailure(409, 'TASK_ROOM_OCCUPIED', { roomId: room.id });
    closureId = randomUUID();
    await db.insertInto('room_closure').values({ id: closureId, room_id: room.id, type: 'MAINTENANCE', during: `[${input.closure.during.from},${input.closure.during.to})`, reason: input.closure.reason, created_by: actor.id }).execute();
  }
  const id = randomUUID();
  await db.insertInto('task').values({ id, room_id: room.id, type: input.type, description: input.description, created_by: actor.id, closure_id: closureId }).execute();
  await db.updateTable('room').set({ version: room.version + 1, updated_at: new Date() }).where('id', '=', room.id).execute();
  return id;
}
async function changeTask(db: Transaction<Database>, actor: TaskActor, operation: Exclude<TaskOperation, 'create'> | 'create', id: string, input: TaskVersion | TaskAssign | TaskCancel) {
  const task = await lockTask(db, id, input.expectedVersion);
  // Preserve causal order if the DB wall clock moves backwards. Round UP to the API's millisecond
  // precision in PostgreSQL, never down through a JS Date; reuse the value for every linked event.
  const timestamp = (await sql<{ at: string }>`select date_trunc('milliseconds', greatest(clock_timestamp(), created_at, updated_at) + interval '999 microseconds')::text as at from task where id=${id}`.execute(db)).rows[0]!.at;
  const now = sql<Date>`${timestamp}::timestamptz`;
  if (operation === 'cancel') {
    if (task.type === 'CLEANING' || task.closure_id !== null) throw new ApiFailure(409, 'TASK_CANCEL_FORBIDDEN', { taskId: id });
    await db.updateTable('task').set({ status: 'CANCELLED', version: task.version + 1, updated_at: now }).where('id', '=', id).execute();
  } else if (operation === 'assign') {
    const target = (input as TaskAssign).assigneeId; if (target) await requireEligibleAssignee(db, target);
    await db.updateTable('task').set({ assignee_id: target, version: task.version + 1, updated_at: now }).where('id', '=', id).execute();
  } else {
    if (task.assignee_id !== null && task.assignee_id !== actor.id) throw new ApiFailure(409, 'TASK_ASSIGNED_TO_OTHER', { taskId: id });
    if ((operation === 'claim' || operation === 'start') && task.status !== 'PENDING') throw new ApiFailure(409, 'TASK_STATE_CONFLICT', { taskId: id });
    if (operation !== 'claim' && task.type === 'CLEANING' && await roomOccupied(db, task.room_id)) throw new ApiFailure(409, 'TASK_ROOM_OCCUPIED', { roomId: task.room_id });
    await db.updateTable('task').set({ assignee_id: actor.id, version: task.version + 1, updated_at: now,
      ...(operation === 'start' ? { status: 'IN_PROGRESS' as const } : {}),
      ...(operation === 'complete' ? { status: 'DONE' as const, completed_at: now, completed_by: actor.id, ...(task.closure_id ? { blocking_released_at: now } : {}) } : {}) }).where('id', '=', id).execute();
    if (operation === 'complete' && task.closure_id) await db.updateTable('room_closure').set({ active: false, cancelled_at: now, cancelled_by: actor.id, cancel_reason: '关联维修任务已完成。', version: sql<number>`version+1` }).where('id', '=', task.closure_id).execute();
  }
  await db.updateTable('room').set({ version: sql<number>`version+1`, updated_at: now }).where('id', '=', task.room_id).execute();
  return id;
}
async function readTaskReceipt(db: Runtime['db'], request: FastifyRequest, key: string, id?: string, abandon = false) {
  const actor = await authenticateTaskActor(db, request); requireTaskCapability(actor, id ? 'tasks.read' : 'tasks.manage');
  if (!id && actor.audience !== 'WEB') throw new ApiFailure(403, 'FORBIDDEN');
  const task = id ? await db.selectFrom('task').selectAll().where('id', '=', id).executeTakeFirst() : undefined;
  if (id && !task) throw new ApiFailure(404, 'NOT_FOUND');
  const actions: TaskOperation[] = id ? ['claim', 'start', 'complete', 'assign', 'cancel'] : ['create'];
  const operations = actions.map(action => namespace(actor, action, id));
  if (id && actor.audience === 'MINIPROGRAM') operations.push(namespace(actor, 'abandoned', id));
  const rows = await db.selectFrom('idempotency').select(['operation', 'response', 'status_code']).where('actor_id', '=', actor.id).where('key', '=', key).where('operation', 'in', operations).execute();
  for (const [index, operation] of operations.entries()) {
    const row = rows.find(entry => entry.operation === operation);
    if (row) { authorize(actor, actions[index] ?? 'complete', task); return TaskOperationReceiptSchema.parse({ state: 'COMPLETED', status: row.status_code, body: row.response }); }
  }
  if (abandon) authorize(actor, 'complete', task);
  return { state: 'NOT_FOUND' as const };
}
export function taskReceipt(runtime: Runtime, request: FastifyRequest, key: string, id?: string) {
  return readTaskReceipt(runtime.db, request, key, id);
}
export function abandonTaskOperation(runtime: Runtime, request: FastifyRequest, key: string, id: string) {
  const initial = initialTaskActor(request);
  return runtime.db.transaction().execute(async db => {
    // The original write and the seal both hold this lock through commit.
    await db.selectFrom('staff').select('id').where('id', '=', initial.id).forUpdate().execute();
    const receipt = await readTaskReceipt(db, request, key, id, true);
    if (receipt.state === 'COMPLETED') return receipt;
    const outcome = await idempotent(db, initial.id, namespace(initial, 'abandoned', id), key, {}, async () => ({
      status: 409, body: asJson(createApiError('OPERATION_ABANDONED', request.id)),
    }));
    return TaskOperationReceiptSchema.parse({ state: 'COMPLETED', ...outcome });
  });
}
