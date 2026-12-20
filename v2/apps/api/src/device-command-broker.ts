import { expireDeviceCommandClaims } from './device-command-expiry.js';
import { deviceCommandRooms } from './device-move.js';
import { validatePendingDeviceCommand } from './device-command-business.js';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './device-command-model.js';
import { DeviceCommandLeaseSchema, DeviceCommandPayloadSchema, DeviceCommandResultSchema, IdSchema, type DeviceCommandLease } from '@hms/contracts';
import { classifyIssueResult } from '@hms/domain';
import { authenticateDevice, deviceOperation } from './device-control.js';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { lockReservationRooms } from './reservation-locks.js';
import { requestHash } from './security.js';
type Db = Kysely<Database>; type Tx = Transaction<Database>;
async function clock(db: Db) { return (await sql<{now: Date}>`select clock_timestamp() as now`.execute(db)).rows[0]!.now; }
function key(value: string) { if (!IdSchema.safeParse(value).success) throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED'); }
export async function expireCommandClaims(db: Tx, deviceId: string, now: Date) {
  await expireDeviceCommandClaims(db,{deviceId,now});
}
/** No database connection is held between long-poll attempts. Only the first response contains a lease. */
export async function claimCommandOnce(db: Db, authorization: unknown, operationKey: string, completeEmpty: boolean): Promise<{command: DeviceCommandLease | null}> {
  key(operationKey); const initial = await authenticateDevice(db, authorization);
  const candidate = await db.selectFrom('device_command').selectAll().where('target_device_id', '=', initial.id).where('state', '=', 'PENDING').orderBy('created_at').orderBy('id').executeTakeFirst();
  return db.transaction().execute(async tx => {
    if (candidate) {
      await tx.selectFrom('staff').select('id').where('id', '=', candidate.actor_id).forShare().execute();
      await lockReservationRooms(tx, await deviceCommandRooms(tx, candidate));
    }
    const identity = await authenticateDevice(tx, authorization, true), now = await clock(tx);
    const previous = await tx.selectFrom('device_operation').selectAll().where('device_id', '=', identity.id).where('key', '=', operationKey).executeTakeFirst();
    if (previous) {
      if (previous.operation !== 'commands.claim' || previous.request_hash !== requestHash({})) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT');
      return { command: null };
    }
    await expireCommandClaims(tx, identity.id, now);
    const busy = await tx.selectFrom('device_command').select('id').where('target_device_id', '=', identity.id).where('state', '=', 'CLAIMED').executeTakeFirst();
    const device = await tx.selectFrom('device').select(['adapter_state', 'last_seen_at']).where('id', '=', identity.id).executeTakeFirstOrThrow();
    let lease: DeviceCommandLease | null = null;
    if (!busy && candidate && device.adapter_state === 'READY' && device.last_seen_at !== null && now.valueOf() - device.last_seen_at.valueOf() <= 60000) {
      const command = await tx.selectFrom('device_command').selectAll().where('id', '=', candidate.id).forUpdate().executeTakeFirstOrThrow();
      if (command.state === 'PENDING') {
        try { await validatePendingDeviceCommand(tx, command); }
        catch (error) {
          if (!(error instanceof ApiFailure)) throw error;
          await tx.updateTable('device_command').set({ state: 'FAILED', finished_at: now, business_state: 'NO_CHANGE', business_error: error.code }).where('id', '=', command.id).execute();
          await tx.insertInto('audit_event').values({ actor_id: null, action: 'device.command.cancelled', entity_type: 'device_command', entity_id: command.id, before_after: { code: error.code, deviceId: identity.id }, request_id: operationKey }).execute();
        }
        const current = await tx.selectFrom('device_command').select('state').where('id', '=', command.id).executeTakeFirstOrThrow();
        if (current.state === 'PENDING') {
          const unknownAfter = new Date(now.valueOf() + 360000);
          const payload = DeviceCommandPayloadSchema.parse(command.payload);
          await tx.updateTable('device_command').set({ state: 'CLAIMED', claimed_at: now, unknown_after: unknownAfter }).where('id', '=', command.id).execute();
          lease = DeviceCommandLeaseSchema.parse({ id: command.id, payload, claimedAt: now.toISOString(), unknownAfter: unknownAfter.toISOString() });
          await tx.insertInto('audit_event').values({ actor_id: null, action: 'device.command.claimed', entity_type: 'device_command', entity_id: command.id, before_after: { deviceId: identity.id, kind: command.kind }, request_id: operationKey }).execute();
        }
      }
    }
    // A lost response must not cause the physical operation to be delivered twice.
    if (lease || completeEmpty) await tx.insertInto('device_operation').values({ device_id: identity.id, key: operationKey, operation: 'commands.claim', request_hash: requestHash({}), response: { command: null }, status_code: 200 }).execute();
    return { command: lease };
  });
}
export async function recordDeviceCommandResult(db: Db, authorization: unknown, commandId: string, operationKey: string, input: unknown): Promise<{accepted: true}> {
  key(operationKey); const parsed = DeviceCommandResultSchema.safeParse(input);
  if (!parsed.success) throw new ApiFailure(400, 'VALIDATION_ERROR');
  const result = parsed.data, hash = requestHash(result);
  const initial = await authenticateDevice(db, authorization);
  const target = await db.selectFrom('device_command').select('room_id').where('id', '=', commandId).where('target_device_id', '=', initial.id).executeTakeFirst();
  if (!target) throw new ApiFailure(409, 'COMMAND_NOT_FOUND');
  return db.transaction().execute(async tx => {
    if (target.room_id) await lockReservationRooms(tx, [target.room_id]);
    const identity = await authenticateDevice(tx, authorization, true);
    const command = await tx.selectFrom('device_command').selectAll().where('id', '=', commandId).where('target_device_id', '=', identity.id).forUpdate().executeTakeFirst();
    if (!command) throw new ApiFailure(409, 'COMMAND_NOT_FOUND');
    if (command.claimed_at === null) throw new ApiFailure(409, 'COMMAND_NOT_CLAIMED');
    if (command.kind !== result.kind) throw new ApiFailure(409, 'COMMAND_RESULT_MISMATCH');
    return deviceOperation(tx, identity, `commands.result:${command.id}`, operationKey, result, async () => {
      const previous = await tx.selectFrom('device_command_result').select('result_hash').where('command_id', '=', command.id).executeTakeFirst();
      if (previous) { if (previous.result_hash !== hash) throw new ApiFailure(409, 'COMMAND_RESULT_CONFLICT'); return { accepted: true as const }; }
      const payload = DeviceCommandPayloadSchema.parse(command.payload), now = await clock(tx);
      let state: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' = result.outcome === 'SUCCESS' ? 'SUCCEEDED' : result.outcome;
      let errorCode: string | null = result.errorCode;
      if (result.kind === 'ISSUE' && payload.kind === 'ISSUE') {
        const classification = classifyIssueResult(payload.amount, result.cards.map(c => c.chipSerial), result.errorCode);
        if (result.outcome !== 'UNKNOWN') state = classification.state;
        if (result.cards.some(c => Date.parse(c.validFrom) < Date.parse(payload.validFrom) || Date.parse(c.validUntil) > Date.parse(payload.validUntil))) { state = 'UNKNOWN'; errorCode = 'COMMAND_RESULT_MISMATCH'; }
        if (classification.needsReconciliation) { state = 'UNKNOWN'; errorCode = 'COMMAND_RESULT_MISMATCH'; }
      }
      if (result.kind === 'DISABLE' && payload.kind === 'DISABLE' && result.outcome === 'SUCCESS' && result.chipSerial !== payload.chipSerial) { state = 'UNKNOWN'; errorCode = 'COMMAND_RESULT_MISMATCH'; }
      await tx.insertInto('device_command_result').values({ command_id: command.id, result_hash: hash, result: asJson(result), reported_at: now }).execute();
      if (result.kind === 'ISSUE' && result.cards.length) await tx.insertInto('device_command_card').values(result.cards.map((card, ordinal) => ({ command_id: command.id, ordinal, chip_serial: card.chipSerial, valid: `[${card.validFrom},${card.validUntil})` }))).execute();
      await tx.updateTable('device_command').set({ state, finished_at: now, business_state: state === 'UNKNOWN' ? 'REQUIRES_RECONCILIATION' : command.kind === 'READ' ? 'NO_CHANGE' : 'PENDING', business_error: errorCode }).where('id', '=', command.id).execute();
      await tx.insertInto('audit_event').values({ actor_id: null, action: 'device.command.reported', entity_type: 'device_command', entity_id: command.id, before_after: { deviceId: identity.id, kind: command.kind, state, confirmedCount: result.kind === 'ISSUE' ? result.cards.length : null, errorCode }, request_id: operationKey }).execute();
      return { accepted: true as const };
    });
  });
}
