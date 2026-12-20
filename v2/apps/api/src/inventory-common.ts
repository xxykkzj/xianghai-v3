import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import type { FastifyRequest } from 'fastify';
import { capabilitiesForRoles, createApiError, type Capability } from '@hms/contracts';
import { redactSensitive } from '@hms/domain';
import type { Database, JsonValue } from '@hms/db';
import { authenticate } from './authentication.js';
import { ApiFailure } from './errors.js';
import { idempotent, type Outcome } from './mutations.js';
import type { Runtime } from './runtime.js';
export type InventoryDatabase = Runtime['db'] | Transaction<Database>;
export interface InventoryChange {
  status: number; body: JsonValue; entityType: string; entityId: string; beforeAfter: JsonValue; notify?: boolean; recordAudit?: boolean;
}
export function asJson(value: unknown): JsonValue { return JSON.parse(JSON.stringify(value)) as JsonValue; }
export function requireVersion(actual: number, expected: number) { if (actual !== expected) throw new ApiFailure(409, 'STALE_VERSION'); }
export function constraintFailure(error: unknown): ApiFailure | undefined {
  if (error instanceof ApiFailure) return error;
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  if (error.code === '23505') return new ApiFailure(409, 'INVENTORY_DUPLICATE');
  if (error.code === '23503') return new ApiFailure(409, 'ROOM_IN_USE');
  if (error.code === '23514' || error.code === '22P02') return new ApiFailure(400, 'VALIDATION_ERROR');
  return undefined;
}
export async function inventoryWrite(runtime: Runtime, request: FastifyRequest, capability: Capability, operation: string, input: unknown,
  perform: (db: Transaction<Database>, actorId: string) => Promise<InventoryChange>): Promise<Outcome> {
  const initial = request.actor; const key = request.headers['idempotency-key'];
  if (!initial) throw new ApiFailure(401, 'AUTH_REQUIRED');
  if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
  return runtime.db.transaction().execute(async (trx) => {
    await trx.selectFrom('staff').select('id').where('id', '=', initial.id).forUpdate().execute();
    const actor = await authenticate(trx, request);
    if (!capabilitiesForRoles(actor.roles).includes(capability)) throw new ApiFailure(403, 'FORBIDDEN');
    return idempotent(trx, actor.id, operation, key, input, async () => {
      await sql`savepoint inventory_write`.execute(trx);
      try {
        const change = await perform(trx, actor.id);
        if (change.recordAudit !== false) await trx.insertInto('audit_event').values({ actor_id: actor.id, action: operation.split(':')[0]!, entity_type: change.entityType,
          entity_id: change.entityId, before_after: asJson(redactSensitive(change.beforeAfter)), request_id: request.id }).execute();
        if (change.notify !== false) {
        const eventId = randomUUID();
        await trx.insertInto('outbox').values({ id: eventId, topic: operation.split(':')[0]!, payload: { entityType: change.entityType, entityId: change.entityId, operationKey: key, text: '房源资料或停用记录已更新，请刷新房态核对。' }, last_error: null, completed_at: null }).execute();
        if (!await runtime.boss.send(runtime.outboxQueue, { eventId }, { db: fromKysely(trx) })) throw new Error('OUTBOX_ENQUEUE_FAILED');
        }
        // Force deferred inventory invariants inside the savepoint, before storing a successful receipt.
        await sql`set constraints all immediate`.execute(trx);
        await sql`release savepoint inventory_write`.execute(trx);
        return { status: change.status, body: change.body };
      } catch (error) {
        const failure = constraintFailure(error);
        if (!failure) throw error;
        await sql`rollback to savepoint inventory_write`.execute(trx);
        await sql`release savepoint inventory_write`.execute(trx);
        return { status: failure.status, body: asJson(createApiError(failure.code, request.id, failure.details)) };
      }
    });
  });
}
