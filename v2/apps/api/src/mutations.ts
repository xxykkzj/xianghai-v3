import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { fromKysely } from 'pg-boss';
import { capabilitiesForRoles, createApiError, type StaffRoleMutation, type StaffSummary } from '@hms/contracts';
import type { Database, JsonValue } from '@hms/db';
import type { FastifyRequest } from 'fastify';
import { authenticate } from './authentication.js';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { requestHash } from './security.js';
export interface Outcome { status: number; body: JsonValue }
export async function idempotent(trx: Transaction<Database>, actorId: string, operation: string, key: string, input: unknown,
  perform: () => Promise<Outcome>, resume?: (previous: Outcome) => boolean): Promise<Outcome> {
  const hash = requestHash(input);
  await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([actorId, operation, key])}, 0))`.execute(trx);
  const previous = await trx.selectFrom('idempotency').selectAll().where('actor_id', '=', actorId).where('operation', '=', operation).where('key', '=', key).executeTakeFirst();
  if (previous) {
    if (previous.request_hash !== hash) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT');
    const receipt = { status: previous.status_code, body: previous.response };
    if (!resume?.(receipt)) return receipt;
    const result = await perform();
    await trx.updateTable('idempotency').set({ response: result.body, status_code: result.status })
      .where('actor_id', '=', actorId).where('operation', '=', operation).where('key', '=', key).execute();
    return result;
  }
  const outcome = await perform();
  await trx.insertInto('idempotency').values({ actor_id: actorId, operation, key, request_hash: hash, response: outcome.body, status_code: outcome.status }).execute();
  return outcome;
}
export async function staffSummary(db: Runtime['db'], id: string): Promise<StaffSummary | undefined> {
  const staff = await db.selectFrom('staff').select(['id', 'name', 'status']).where('id', '=', id).executeTakeFirst();
  if (!staff) return undefined;
  const roles = await db.selectFrom('staff_role').select('role').where('staff_id', '=', id).orderBy('role').execute();
  return { id: staff.id, name: staff.name, enabled: staff.status === 'ACTIVE', roles: roles.map((r) => r.role) };
}
export async function updateAccess(runtime: Runtime, request: FastifyRequest, target: string, change: StaffRoleMutation, key: string): Promise<Outcome> {
  const initial = request.actor;
  if (!initial) throw new ApiFailure(401, 'AUTH_REQUIRED');
  return runtime.db.transaction().execute(async (trx) => {
    // Lock authority and target in stable order, then re-read authority inside the write transaction.
    await trx.selectFrom('staff').select('id').where('id', 'in', [...new Set([initial.id, target])].sort()).orderBy('id').forUpdate().execute();
    const actor = await authenticate(trx, request);
    if (!capabilitiesForRoles(actor.roles).includes('staff.manage')) throw new ApiFailure(403, 'FORBIDDEN');
    return idempotent(trx, actor.id, `staff.access:${target}`, key, change, async () => {
      const before = await staffSummary(trx, target);
      if (!before) { const error = createApiError('NOT_FOUND', request.id); return { status: 404, body: { code: error.code, message: error.message, requestId: error.requestId } }; }
      await trx.updateTable('staff').set({ status: change.enabled ? 'ACTIVE' : 'DISABLED' }).where('id', '=', target).execute();
      await trx.deleteFrom('staff_role').where('staff_id', '=', target).execute();
      if (change.roles.length) await trx.insertInto('staff_role').values(change.roles.map((role) => ({ staff_id: target, role }))).execute();
      const after = { ...before, enabled: change.enabled, roles: [...change.roles].sort() };
      await trx.insertInto('audit_event').values({ actor_id: actor.id, action: 'staff.access.changed', entity_type: 'staff', entity_id: target,
        before_after: { before: { enabled: before.enabled, roles: before.roles }, after: { enabled: after.enabled, roles: after.roles } }, request_id: request.id }).execute();
      const eventId = randomUUID();
      await trx.insertInto('outbox').values({ id: eventId, topic: 'staff.access.changed', payload: { staffId: target, operationKey: key, text: '员工岗位或启用状态已变更，请刷新会话核对。' }, last_error: null, completed_at: null }).execute();
      const jobId = await runtime.boss.send(runtime.outboxQueue, { eventId }, { db: fromKysely(trx) });
      if (!jobId) throw new Error('OUTBOX_ENQUEUE_FAILED');
      return { status: 200, body: { staff: after } };
    });
  });
}
