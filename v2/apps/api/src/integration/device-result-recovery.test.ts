import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { saveBuilding } from '../inventory-catalog.js';
import { buildCardRiskSnapshot } from '../card-risk.js';
import { configureDeviceResultTransaction } from '../device-result-transaction.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { DeskResponseSchema } from '@hms/contracts';
import * as control from '../device-control.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import * as business from '../device-command-business.js';
import { runDeviceResultRecovery } from '../device-result-recovery.js';
import { digest } from '../security.js';
const actorId = '00000000-0000-4000-8000-000000000002';
const adminId = '00000000-0000-4000-8000-000000000001';
let handle: ReturnType<typeof createDatabase>;
let originalExpiry: string | null;
beforeAll(async () => { handle = createDatabase(inject('databaseUrl')); originalExpiry = (await handle.db.selectFrom('stay_settings').select('card_expiry_local_time').executeTakeFirstOrThrow()).card_expiry_local_time; await handle.db.updateTable('stay_settings').set({ card_expiry_local_time: '12:00:00' }).execute(); });
afterAll(async () => { if (handle) { await handle.db.updateTable('stay_settings').set({ card_expiry_local_time: originalExpiry }).execute(); await handle.destroy(); } });
async function paired() {
  const building = randomUUID(); await handle.db.insertInto('building').values({ id: building, name: `合成命令楼-${syntheticLabel(building)}`, key_mode: 'NONE' }).execute();
  const created = await handle.db.transaction().execute(db => control.createDesk(db, adminId, { name: `合成命令桌-${syntheticLabel()}`, buildingIds: [building], staffIds: [actorId] }));
  const desk = DeskResponseSchema.parse(created.body).desk, code = randomBytes(32).toString('base64url'), secret = randomBytes(32).toString('base64url');
  await handle.db.insertInto('device_pairing').values({ id: randomUUID(), desk_id: desk.id, created_by: adminId, code_digest: digest(`device-pairing:v1:${code}`), created_at: sql<Date>`statement_timestamp()`, expires_at: sql<Date>`statement_timestamp()+interval '10 minutes'` }).execute();
  const { device } = await handle.db.transaction().execute(db => control.pairDevice(db, { pairingCode: code, clientSecret: secret, programVersion: '0.8.0' }, randomUUID()));
  await handle.db.transaction().execute(db => control.heartbeatDevice(db, `Device ${device.id}.${secret}`, randomUUID(), { programVersion: '0.8.0', adapterState: 'READY', executingCommandId: null }));
  return { building, desk, device, authorization: `Device ${device.id}.${secret}` };
}
async function command(value: Awaited<ReturnType<typeof paired>>, id = randomUUID()) { await handle.db.insertInto('device_command').values({ id, desk_id: value.desk.id, target_device_id: value.device.id, actor_id: actorId, room_id: null, room_stay_id: null, key_card_id: null, kind: 'READ', payload: { kind: 'READ' }, context: {} }).execute(); return id;
}
const failedRead = { kind: 'READ' as const, outcome: 'FAILED' as const, errorCode: 'NO_CARD' as const, card: null };
const claim = (value: Awaited<ReturnType<typeof paired>>, key = randomUUID()) => claimCommandOnce(handle.db, value.authorization, key, true);
const quiet = () => undefined;
describe('DEV-05 KEY-05 OPS-01 durable result recovery', () => {
  it('recovers business processing after result commit without redelivering a physical command', async () => {
    const value = await paired(), id = await command(value); await claim(value);
    await recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), failedRead);
    expect((await handle.db.selectFrom('device_command').select('business_applied_at').where('id', '=', id).executeTakeFirstOrThrow()).business_applied_at).toBeNull();
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] })).toMatchObject({ scanned: 1, completed: 1, failed: 0 });
    expect((await handle.db.selectFrom('device_command').select('business_applied_at').where('id', '=', id).executeTakeFirstOrThrow()).business_applied_at).not.toBeNull();
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] })).toMatchObject({ scanned: 0, completed: 0 });
    expect(await claim(value)).toEqual({ command: null });
    expect(await handle.db.selectFrom('device_command_result').select('command_id').where('command_id', '=', id).execute()).toHaveLength(1);
  });
  it('background timeout becomes UNKNOWN without a claim request or fabricated physical result', async () => {
    const value = await paired(), id = await command(value);
    await handle.db.updateTable('device_command').set({ state: 'CLAIMED', claimed_at: sql<Date>`statement_timestamp()-interval '361 seconds'`, unknown_after: sql<Date>`statement_timestamp()-interval '1 second'` }).where('id', '=', id).execute();
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] })).toMatchObject({ expired: 1, scanned: 0 });
    expect((await handle.db.selectFrom('device_command').select(['state', 'business_state']).where('id', '=', id).executeTakeFirstOrThrow())).toEqual({ state: 'UNKNOWN', business_state: 'REQUIRES_RECONCILIATION' });
    expect(await handle.db.selectFrom('device_command_result').select('command_id').where('command_id', '=', id).execute()).toHaveLength(0);
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] })).toMatchObject({ expired: 0, scanned: 0 });
    expect(await handle.db.selectFrom('audit_event').select('id').where('entity_id', '=', id).where('action', '=', 'device.command.timeout').execute()).toHaveLength(1);
  });
  it('a failed binding does not starve the next keyset page and is retried on the next sweep', async () => {
    const value = await paired(), ids: string[] = [];
    for (let i = 0; i < 3; i++) { const id = await command(value); ids.push(id); await claim(value); await recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), failedRead); }
    ids.sort(); const logs: Record<string, unknown>[] = [];
    const original = business.applyDeviceCommandResult;
    const failure = vi.spyOn(business, 'applyDeviceCommandResult').mockImplementation(async (db, id) => { if (id === ids[0]) throw new Error('synthetic storage fault; never log raw error'); await original(db, id); });
    try {
      const first = await runDeviceResultRecovery(handle.db, entry => { logs.push(entry); }, { onlyCommandIds: ids, batchSize: 1 });
      expect(first).toMatchObject({ failed: 1, completed: 0, afterId: ids[0] });
      expect(logs).toEqual([{ level: 'error', code: 'DEVICE_BUSINESS_RECOVERY_FAILED', commandId: ids[0] }]);
      const next = await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: ids, afterId: first.afterId!, batchSize: 2 });
      expect(next).toMatchObject({ failed: 0, completed: 2 });
    } finally { failure.mockRestore(); }
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: ids })).toMatchObject({ scanned: 1, completed: 1 });
  });
  it('concurrent recovery workers keep the immutable report and original physical state', async () => {
    const value = await paired(), id = await command(value); await claim(value); await recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), failedRead);
    await Promise.all([runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] }), runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] })]);
    expect((await handle.db.selectFrom('device_command').select(['state', 'business_state']).where('id', '=', id).executeTakeFirstOrThrow())).toEqual({ state: 'FAILED', business_state: 'NO_CHANGE' });
    expect(await handle.db.selectFrom('device_command_result').select('command_id').where('command_id', '=', id).execute()).toHaveLength(1);
  });
});

async function issued() {
  const value = await paired(), room = randomUUID(), floor = randomUUID(), roomType = randomUUID(), bed = randomUUID(), reservation = randomUUID(), stay = randomUUID();
  await handle.db.transaction().execute(async db => {
    await db.insertInto('floor').values({ id: floor, building_id: value.building, name: syntheticLabel(floor) }).execute();
    await db.insertInto('room_type').values({ id: roomType, name: syntheticLabel(roomType), default_bed_count: 1, gender_policy: 'ANY' }).execute();
    await db.insertInto('room').values({ id: room, building_id: value.building, floor_id: floor, room_type_id: roomType, number: '合成恢复房', kind: 'GUEST', lock_code: room }).execute();
    await db.insertInto('bed').values({ id: bed, room_id: room, label: '合成床' }).execute();
    await db.updateTable('building').set({ key_mode: 'DEVICE' }).where('id', '=', value.building).execute();
    await db.insertInto('reservation').values({ id: reservation, reference: reservation, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during: '[2099-01-01,2099-01-02)', created_by: actorId }).execute();
    await db.insertInto('room_stay').values({ id: stay, reservation_id: reservation, room_id: room, during: '[2099-01-01,2099-01-02)', exclusive: true, gender_key: 'MALE' }).execute();
    await db.insertInto('bed_hold').values({ id: randomUUID(), room_stay_id: stay, room_id: room, bed_id: bed, during: '[2099-01-01,2099-01-02)', active: true }).execute();
  });
  const created = await handle.db.transaction().execute(async db => { await db.selectFrom('staff').select('id').where('id', '=', actorId).forUpdate().execute(); return business.createDeviceCommand(db, actorId, { kind: 'ISSUE', deskId: value.desk.id, roomStayId: stay, expectedStayVersion: 1, amount: 2 }, randomUUID()); });
  const id = created.command.id, payload = created.command.payload;
  if (payload.kind !== 'ISSUE') throw new Error('synthetic ISSUE required');
  expect((await claim(value)).command?.id).toBe(id);
  const cards = [0, 1].map(() => ({ chipSerial: randomUUID(), validFrom: payload.validFrom, validUntil: payload.validUntil }));
  await recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards });
  return { ...value, id, room, stay, cards };
}
async function setExpired(id: string) {
  await handle.db.updateTable('device_command').set({ state: 'CLAIMED', claimed_at: sql<Date>`statement_timestamp()-interval '361 seconds'`, unknown_after: sql<Date>`statement_timestamp()-interval '1 second'` }).where('id', '=', id).execute();
}
async function timeoutAudits(id: string) { return handle.db.selectFrom('audit_event').select('id').where('entity_id', '=', id).where('action', '=', 'device.command.timeout').execute(); }

describe('OPS-01 DEV-05 KEY-05 all expiry entries and interrupted ISSUE recovery', () => {
  it('claim-triggered expiry records exactly one timeout audit before the worker observes UNKNOWN', async () => {
    const value = await paired(), id = await command(value); await setExpired(id);
    expect(await claim(value)).toEqual({ command: null });
    await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] });
    expect(await timeoutAudits(id)).toHaveLength(1);
    await business.readOwnDeviceCommand(handle.db, actorId, id); await claim(value);
    expect(await timeoutAudits(id)).toHaveLength(1);
  });
  it('GET-triggered expiry records exactly one timeout audit before the worker observes UNKNOWN', async () => {
    const value = await paired(), id = await command(value); await setExpired(id);
    expect((await business.readOwnDeviceCommand(handle.db, actorId, id)).command.state).toBe('UNKNOWN');
    await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] });
    expect(await timeoutAudits(id)).toHaveLength(1);
    await business.readOwnDeviceCommand(handle.db, actorId, id); await claim(value);
    expect(await timeoutAudits(id)).toHaveLength(1);
  });
  it('a real SQL failure after the second card insert rolls back all business writes, then recovery applies once', async () => {
    const value = await issued(), suffix = randomUUID().replaceAll('-', ''), fault = `recovery_fault_${suffix}`;
    const before = await handle.db.selectFrom('device_command_result').selectAll().where('command_id', '=', value.id).executeTakeFirstOrThrow();
    const ledger = await handle.db.selectFrom('device_command_card').selectAll().where('command_id', '=', value.id).orderBy('ordinal').execute();
    await sql`create function ${sql.id(fault)}() returns trigger language plpgsql as ${sql.lit(`BEGIN IF NEW.details->>'commandId'='${value.id}' AND NEW.details->>'ordinal'='1' THEN RAISE EXCEPTION 'SYNTHETIC_BUSINESS_WRITE_FAULT'; END IF; RETURN NEW; END;`)}`.execute(handle.db);
    await sql`create trigger ${sql.id(fault)} before insert on key_card_event for each row execute function ${sql.id(fault)}()`.execute(handle.db);
    try {
      expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ scanned: 1, completed: 0, failed: 1 });
      expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id', '=', value.stay).execute()).toHaveLength(0);
      expect(await handle.db.selectFrom('device_command_card').selectAll().where('command_id', '=', value.id).orderBy('ordinal').execute()).toEqual(ledger);
      expect(await handle.db.selectFrom('audit_event').select('id').where('entity_id', '=', value.id).where('action', '=', 'device.command.applied').execute()).toHaveLength(0);
    } finally { await sql`drop trigger ${sql.id(fault)} on key_card_event`.execute(handle.db); await sql`drop function ${sql.id(fault)}()`.execute(handle.db); }
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ completed: 1, failed: 0 });
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ scanned: 0 });
    expect(await handle.db.selectFrom('device_command_result').selectAll().where('command_id', '=', value.id).executeTakeFirstOrThrow()).toEqual(before);
    const cards = await handle.db.selectFrom('key_card').select('id').where('room_stay_id', '=', value.stay).execute(); expect(cards).toHaveLength(2);
    expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id', 'in', cards.map(c => c.id)).where('type', '=', 'DEVICE_ISSUED').execute()).toHaveLength(2);
    expect(await handle.db.selectFrom('audit_event').select('id').where('entity_id', '=', value.id).where('action', '=', 'device.command.applied').execute()).toHaveLength(1);
    expect(await claim(value)).toEqual({ command: null });
  });
  it('a held room lock fails only its bounded recovery attempt and later pages finish before the lock is released', async () => {
    const value = await issued(), nextId = await command(value, 'ffffffff-ffff-4fff-bfff-fffffffffff1');
    await claim(value); await recordDeviceCommandResult(handle.db, value.authorization, nextId, randomUUID(), failedRead);
    expect(value.id < nextId).toBe(true);
    const holder = await handle.pool.connect(); holder.on('error', quiet);
    await holder.query('BEGIN'); await holder.query("SET LOCAL idle_in_transaction_session_timeout = '2000ms'");
    await holder.query('SELECT id FROM room WHERE id=$1 FOR UPDATE', [value.room]);
    const logs: Record<string, unknown>[] = [];
    const options = { onlyCommandIds: [value.id, nextId], batchSize: 1, applyTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 500 } };
    try {
      const first = await runDeviceResultRecovery(handle.db, entry => { logs.push(entry); }, options);
      expect(first).toMatchObject({ failed: 1, completed: 0, afterId: value.id });
      const next = await runDeviceResultRecovery(handle.db, quiet, { ...options, afterId: first.afterId! });
      expect(next).toMatchObject({ failed: 0, completed: 1 });
      expect(logs).toEqual([{ level: 'error', code: 'DEVICE_BUSINESS_RECOVERY_FAILED', commandId: value.id }]);
      expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id', '=', value.stay).execute()).toHaveLength(0);
      expect((await holder.query('SELECT 1 AS alive')).rows).toEqual([{ alive: 1 }]);
    } finally { try { await holder.query('ROLLBACK'); } catch { /* the server fuse may already have ended it */ } finally { holder.release(); } }
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ completed: 1, failed: 0 });
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ scanned: 0 });
    expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id', '=', value.stay).execute()).toHaveLength(2);
  });
});

describe('DEV-05 transaction-local recovery limits', () => {
  it('commit and rollback restore both PostgreSQL timeouts on the same pooled connection', async () => {
    const probe = createDatabase(inject('databaseUrl'));
    const settings = async () => (await sql<{ pid: number; lock: string; statement: string }>`select pg_backend_pid() as pid, current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement`.execute(probe.db)).rows[0]!;
    try {
      const baseline = await settings();
      await probe.db.transaction().execute(async tx => {
        await configureDeviceResultTransaction(tx, { lockTimeoutMs: 50, statementTimeoutMs: 500 });
        const inside = (await sql<{ pid: number; lock: string; statement: string }>`select pg_backend_pid() as pid, current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement`.execute(tx)).rows[0]!;
        expect(inside).toEqual({ pid: baseline.pid, lock: '50ms', statement: '500ms' });
      });
      expect(await settings()).toEqual(baseline);
      await expect(probe.db.transaction().execute(async tx => { await configureDeviceResultTransaction(tx, { lockTimeoutMs: 60, statementTimeoutMs: 600 }); throw new Error('SYNTHETIC_ROLLBACK'); })).rejects.toThrow('SYNTHETIC_ROLLBACK');
      expect(await settings()).toEqual(baseline);
    } finally { await probe.destroy(); }
  });
});

describe('OPS-01 KEY-10 concurrent expiry and manual fallback recovery', () => {
  it('competing GET, claim and worker expiry commit only one timeout audit', async () => {
    const value = await paired(), id = await command(value); await setExpired(id);
    await Promise.all([business.readOwnDeviceCommand(handle.db, actorId, id), claim(value), runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [id] })]);
    expect(await timeoutAudits(id)).toHaveLength(1);
    expect(await handle.db.selectFrom('device_command').select(['state', 'business_state']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ state: 'UNKNOWN', business_state: 'REQUIRES_RECONCILIATION' });
    expect(await handle.db.selectFrom('device_command_result').select('command_id').where('command_id', '=', id).execute()).toHaveLength(0);
  });
  it('switching to MANUAL after physical ISSUE commit preserves unbound facts and risk during recovery', async () => {
    const value = await issued();
    const result = await handle.db.selectFrom('device_command_result').selectAll().where('command_id', '=', value.id).executeTakeFirstOrThrow();
    const building = await handle.db.selectFrom('building').selectAll().where('id', '=', value.building).executeTakeFirstOrThrow();
    await handle.db.transaction().execute(db => saveBuilding(db, { name: building.name, keyMode: 'MANUAL', expectedVersion: building.version }, building.id));
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ completed: 1, failed: 0 });
    expect(await handle.db.selectFrom('device_command_result').selectAll().where('command_id', '=', value.id).executeTakeFirstOrThrow()).toEqual(result);
    const command = await business.readOwnDeviceCommand(handle.db, actorId, value.id);
    expect(command.command).toMatchObject({ state: 'SUCCEEDED', businessState: 'REQUIRES_RECONCILIATION' });
    expect(command.command.cards).toHaveLength(2);
    expect(command.command.cards.every(card => card.keyCardId === null && card.bindingError === 'COMMAND_TARGET_CHANGED')).toBe(true);
    const risk = await buildCardRiskSnapshot(handle.db, 'CHECK_IN', {}, [{ roomId: value.room, during: { from: '2099-01-01', to: '2099-01-02' } }]);
    expect(risk?.rooms[0]?.unboundCards.map(card => card.commandId)).toEqual([value.id, value.id]);
    await handle.db.transaction().execute(db => saveBuilding(db, { name: building.name, keyMode: 'DEVICE', expectedVersion: building.version + 1 }, building.id));
    expect(await runDeviceResultRecovery(handle.db, quiet, { onlyCommandIds: [value.id] })).toMatchObject({ scanned: 0 });
    expect(await claim(value)).toEqual({ command: null });
    expect(await handle.db.selectFrom('key_card').select('id').where('room_stay_id', '=', value.stay).execute()).toHaveLength(0);
  });
});
