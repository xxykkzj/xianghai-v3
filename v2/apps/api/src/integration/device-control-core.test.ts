import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { DeskResponseSchema, type DeviceHeartbeat } from '@hms/contracts';
import * as control from '../device-control.js';
import { digest } from '../security.js';

const adminId = '00000000-0000-4000-8000-000000000001';
const heartbeat: DeviceHeartbeat = { programVersion: '0.8.0', adapterState: 'READY', executingCommandId: null };
let handle: ReturnType<typeof createDatabase>;
const admin = { id: adminId, roles: ['ADMIN' as const] };
beforeAll(() => { handle = createDatabase(inject('databaseUrl')); });
afterAll(async () => { await handle?.destroy(); });
async function desk(staffIds: string[] = []) {
  const buildingId = randomUUID();
  await handle.db.insertInto('building').values({ id: buildingId, name: `合成桌位楼栋-${syntheticLabel(buildingId)}`, key_mode: 'NONE' }).execute();
  const input = { name: `合成桌位-${syntheticLabel()}`, buildingIds: [buildingId], staffIds };
  const result = await handle.db.transaction().execute(db => control.createDesk(db, adminId, input));
  return DeskResponseSchema.parse(result.body).desk;
}
async function invitation(deskId: string, ageMinutes = 0) {
  const id = randomUUID(), code = randomBytes(32).toString('base64url');
  await handle.db.insertInto('device_pairing').values({ id, desk_id: deskId, code_digest: digest(`device-pairing:v1:${code}`), created_by: adminId,
    created_at: sql<Date>`statement_timestamp() - ${ageMinutes} * interval '1 minute'`,
    expires_at: sql<Date>`statement_timestamp() - ${ageMinutes} * interval '1 minute' + interval '10 minutes'` }).execute();
  return { id, code };
}
async function inputFor(deskId: string, ageMinutes = 0) {
  const pairing = await invitation(deskId, ageMinutes);
  return { pairing, input: { pairingCode: pairing.code, clientSecret: randomBytes(32).toString('base64url'), programVersion: '0.8.0' }, key: randomUUID() };
}
const pair = (value: Awaited<ReturnType<typeof inputFor>>) => handle.db.transaction().execute(db => control.pairDevice(db, value.input, value.key));
async function device() {
  const assigned = await desk(), claim = await inputFor(assigned.id), result = await pair(claim);
  return { assigned, claim, device: result.device, authorization: `Device ${result.device.id}.${claim.input.clientSecret}` };
}
const beat = (authorization: string, key = randomUUID(), input = heartbeat) => handle.db.transaction().execute(db => control.heartbeatDevice(db, authorization, key, input));
async function staff() {
  const id = randomUUID(); await handle.db.insertInto('staff').values({ id, name: '合成设备操作员工', status: 'ACTIVE' }).execute();
  await handle.db.insertInto('staff_role').values({ staff_id: id, role: 'FRONT_DESK' }).execute();
  return { id, roles: ['FRONT_DESK' as const] };
}
async function toggle(value: Awaited<ReturnType<typeof desk>>, active: boolean) {
  const { id, version, ...fields } = value;
  const changed = await handle.db.transaction().execute(db => control.updateDesk(db, id, adminId, { ...fields, expectedVersion: version, active }));
  return DeskResponseSchema.parse(changed.body).desk;
}

describe('DEV-02 DEV-04 DEV-05 IAM-02: real PostgreSQL device control invariants', () => {
  it('administrator pairing metadata survives refresh without revealing code, while other actors are denied', async () => {
    const assigned = await desk(), active = await inputFor(assigned.id), expired = await inputFor(assigned.id, 11), revoked = await inputFor(assigned.id);
    await handle.db.transaction().execute(db => control.revokeDevicePairing(db, revoked.pairing.id, adminId, { reason: '合成作废配对' }));
    const listed = await control.readDevicePairings(handle.db, admin);
    expect(listed.pairings).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: active.pairing.id, state: 'ACTIVE' }), expect.objectContaining({ id: expired.pairing.id, state: 'EXPIRED' }),
      expect.objectContaining({ id: revoked.pairing.id, state: 'REVOKED' }),
    ]));
    for (const value of [active, expired, revoked]) expect(JSON.stringify(listed)).not.toContain(value.input.pairingCode);
    await expect(control.readDevicePairings(handle.db, await staff())).rejects.toMatchObject({ status: 403 });
  });
  it('desk pause and resume are versioned; pause immediately blocks both existing device receipts and fresh pairing', async () => {
    const value = await device(), key = randomUUID(), pending = await inputFor(value.assigned.id);
    await beat(value.authorization, key);
    const paused = await toggle(value.assigned, false); expect(paused).toMatchObject({ active: false, version: 2 });
    await expect(control.authenticateDevice(handle.db, value.authorization)).rejects.toMatchObject({ status: 403, code: 'DEVICE_DESK_FORBIDDEN' });
    await expect(beat(value.authorization, key)).rejects.toMatchObject({ status: 403 });
    await expect(pair(pending)).rejects.toMatchObject({ status: 409, code: 'DEVICE_DESK_INACTIVE' });
    await expect(pair(value.claim)).rejects.toMatchObject({ status: 409, code: 'DEVICE_DESK_INACTIVE' });
    expect((await control.readDevices(handle.db, admin)).devices.find(d => d.id === value.device.id)?.online).toBe(false);
    await expect(toggle(value.assigned, true)).rejects.toMatchObject({ code: 'STALE_VERSION' });
    expect(await toggle(paused, true)).toMatchObject({ active: true, version: 3 });
    expect(await control.authenticateDevice(handle.db, value.authorization)).toEqual({ id: value.device.id, deskId: value.assigned.id });
  });
  it('allowed staff and buildings are checked currently, including no administrator desk-assignment bypass', async () => {
    const front = await staff(), assigned = await desk([front.id]), other = await desk();
    const visible = await control.readDesks(handle.db, front); expect(visible.desks.map(d => d.id)).toContain(assigned.id); expect(visible.desks.map(d => d.id)).not.toContain(other.id);
    await handle.db.transaction().execute(db => control.requireDeskCommandAccess(db, front.id, assigned.id, assigned.buildingIds[0]));
    await expect(handle.db.transaction().execute(db => control.requireDeskCommandAccess(db, adminId, assigned.id))).rejects.toMatchObject({ code: 'DEVICE_DESK_FORBIDDEN' });
    await expect(handle.db.transaction().execute(db => control.requireDeskCommandAccess(db, front.id, assigned.id, other.buildingIds[0]))).rejects.toMatchObject({ code: 'DEVICE_DESK_FORBIDDEN' });
    await handle.db.deleteFrom('staff_role').where('staff_id', '=', front.id).execute();
    await expect(handle.db.transaction().execute(db => control.requireDeskCommandAccess(db, front.id, assigned.id))).rejects.toMatchObject({ code: 'DEVICE_DESK_FORBIDDEN' });
  });
  it('pairing is single-use and response loss recovers the exact device only with the same complete claim', async () => {
    const value = await device(); expect(await pair(value.claim)).toEqual({ device: value.device });
    await expect(pair({ ...value.claim, key: randomUUID() })).rejects.toMatchObject({ code: 'DEVICE_PAIRING_USED' });
    await expect(pair({ ...value.claim, input: { ...value.claim.input, clientSecret: randomBytes(32).toString('base64url') } })).rejects.toMatchObject({ code: 'DEVICE_PAIRING_USED' });
    await expect(pair({ ...value.claim, input: { ...value.claim.input, programVersion: '0.8.1' } })).rejects.toMatchObject({ code: 'DEVICE_PAIRING_USED' });
    const stored = await handle.db.selectFrom('device').selectAll().where('id', '=', value.device.id).executeTakeFirstOrThrow();
    const receipt = await handle.db.selectFrom('device_pairing').selectAll().where('id', '=', value.claim.pairing.id).executeTakeFirstOrThrow();
    const audit = await handle.db.selectFrom('audit_event').selectAll().where('entity_id', '=', value.device.id).execute();
    expect(audit).toHaveLength(1); expect(audit[0]).toMatchObject({ actor_id: null, action: 'device.paired' });
    for (const raw of [value.claim.input.clientSecret, value.claim.input.pairingCode]) expect(JSON.stringify({ stored, receipt, audit, response: value.device })).not.toContain(raw);
    expect(receipt.claim_key).toBe(value.claim.key); expect(receipt.claim_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('expired and revoked unused pairing codes cannot create devices', async () => {
    const assigned = await desk(), expired = await inputFor(assigned.id, 11), revoked = await inputFor(assigned.id);
    await handle.db.transaction().execute(db => control.revokeDevicePairing(db, revoked.pairing.id, adminId, { reason: '合成撤销' }));
    for (const value of [expired, revoked]) await expect(pair(value)).rejects.toMatchObject({ status: 401, code: 'DEVICE_PAIRING_INVALID' });
    expect(await handle.db.selectFrom('device').select('id').where('desk_id', '=', assigned.id).execute()).toHaveLength(0);
  });
  it('only one unrevoked device occupies a desk and a revoked device needs a fresh secret and pairing', async () => {
    const value = await device(), next = await inputFor(value.assigned.id);
    await expect(pair(next)).rejects.toMatchObject({ code: 'DEVICE_DESK_IN_USE' });
    await handle.db.transaction().execute(db => control.revokeDevice(db, value.device.id, adminId, { expectedVersion: 1, reason: '合成退役' }));
    await expect(pair(value.claim)).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    await expect(pair({ ...next, input: { ...next.input, clientSecret: value.claim.input.clientSecret } })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const replacement = await pair(next); expect(replacement.device.id).not.toBe(value.device.id);
    expect(await handle.db.selectFrom('device').select('id').where('desk_id', '=', value.assigned.id).execute()).toHaveLength(2);
  });
  it.each(['claim_key', 'secret'] as const)('concurrent cross-desk %s reuse yields one device and a structured conflict after both prechecks', async kind => {
    const first = await inputFor((await desk()).id), second = await inputFor((await desk()).id);
    if (kind === 'claim_key') second.key = first.key; else second.input.clientSecret = first.input.clientSecret;
    const blocker = await handle.pool.connect(); let results: Promise<PromiseSettledResult<Awaited<ReturnType<typeof pair>>>[]> | undefined;
    try {
      await blocker.query('BEGIN'); await blocker.query('LOCK TABLE device IN SHARE MODE');
      results = Promise.allSettled([pair(first), pair(second)]);
      // Both insert statements must reach the relation lock, after their independent prechecks.
      await expect.poll(async () => Number((await handle.pool.query<{ n: string }>("select count(*) n from pg_locks where relation='device'::regclass and mode='RowExclusiveLock' and not granted")).rows[0]!.n), { timeout: 5000 }).toBe(2);
      await blocker.query('ROLLBACK');
      const finished = await results, success = finished.filter(r => r.status === 'fulfilled'), failure = finished.find(r => r.status === 'rejected');
      expect(success).toHaveLength(1); expect(failure).toMatchObject({ status: 'rejected', reason: { status: 409, code: 'IDEMPOTENCY_CONFLICT' } });
      expect(await handle.db.selectFrom('device').select('id').where('desk_id', 'in', [(await handle.db.selectFrom('device_pairing').select('desk_id').where('id', '=', first.pairing.id).executeTakeFirstOrThrow()).desk_id,
        (await handle.db.selectFrom('device_pairing').select('desk_id').where('id', '=', second.pairing.id).executeTakeFirstOrThrow()).desk_id]).execute()).toHaveLength(1);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await results; }
  });
  it('concurrent same-pair claims recover one identity and never create duplicate physical clients', async () => {
    const claim = await inputFor((await desk()).id), results = await Promise.all(Array.from({ length: 8 }, () => pair(claim)));
    expect(new Set(results.map(r => r.device.id)).size).toBe(1);
    expect(await handle.db.selectFrom('device').select('id').where('pairing_id', '=', claim.pairing.id).execute()).toHaveLength(1);
  });
  it('heartbeats use database time and stable receipts; over 60 seconds is offline, replay does not renew liveness', async () => {
    const value = await device(), key = randomUUID(), before = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(handle.db)).rows[0]!.now;
    const first = await beat(value.authorization, key); expect(first.device).toMatchObject({ online: true, adapterState: 'READY', version: 1 });
    expect(Date.parse(first.device.lastSeenAt!)).toBeGreaterThanOrEqual(before.valueOf());
    await handle.db.updateTable('device').set({ last_seen_at: sql<Date>`clock_timestamp() - interval '61 seconds'` }).where('id', '=', value.device.id).execute();
    const aged = await handle.db.selectFrom('device').select('last_seen_at').where('id', '=', value.device.id).executeTakeFirstOrThrow();
    expect(await beat(value.authorization, key)).toEqual(first);
    expect(await handle.db.selectFrom('device').select('last_seen_at').where('id', '=', value.device.id).executeTakeFirstOrThrow()).toEqual(aged);
    expect((await control.readDevices(handle.db, admin)).devices.find(d => d.id === value.device.id)?.online).toBe(false);
    await handle.db.updateTable('device').set({ last_seen_at: sql<Date>`clock_timestamp() - interval '59 seconds'` }).where('id', '=', value.device.id).execute();
    expect((await control.readDevices(handle.db, admin)).devices.find(d => d.id === value.device.id)?.online).toBe(true);
    await expect(beat(value.authorization, key, { ...heartbeat, adapterState: 'ERROR' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(beat(value.authorization, randomUUID(), { ...heartbeat, executingCommandId: randomUUID() })).rejects.toMatchObject({ code: 'COMMAND_NOT_FOUND' });
    expect(await handle.db.selectFrom('device_operation').select('key').where('device_id', '=', value.device.id).execute()).toHaveLength(1);
  });
  it('heartbeats accept only this device’s claimed or unknown command and authentication always returns canonical IDs', async () => {
    const own = await device(), other = await device();
    const authorization = `Device ${own.device.id.toUpperCase()}.${own.claim.input.clientSecret}`;
    const identity = { id: own.device.id, deskId: own.assigned.id };
    expect(await control.authenticateDevice(handle.db, authorization)).toEqual(identity);
    expect(await handle.db.transaction().execute(db => control.authenticateDevice(db, authorization, true))).toEqual(identity);
    async function command(owner: typeof own, state: 'PENDING' | 'CLAIMED' | 'UNKNOWN' | 'SUCCEEDED' | 'FAILED') {
      const id = randomUUID(), claimed = state !== 'PENDING', finished = state === 'SUCCEEDED' || state === 'FAILED';
      await handle.db.insertInto('device_command').values({ id, desk_id: owner.assigned.id, target_device_id: owner.device.id, actor_id: adminId,
        room_id: null, room_stay_id: null, key_card_id: null, kind: 'READ', state, payload: { kind: 'READ' }, context: {},
        claimed_at: claimed ? sql<Date>`statement_timestamp()` : null,
        unknown_after: claimed ? sql<Date>`statement_timestamp() + interval '360 seconds'` : null,
        finished_at: finished ? sql<Date>`statement_timestamp()` : null }).execute();
      return id;
    }
    for (const state of ['CLAIMED', 'UNKNOWN'] as const) {
      const id = await command(own, state);
      expect((await beat(authorization, randomUUID(), { ...heartbeat, executingCommandId: id })).device.id).toBe(own.device.id);
    }
    const denied = [randomUUID(), await command(other, 'CLAIMED')];
    for (const state of ['PENDING', 'SUCCEEDED', 'FAILED'] as const) denied.push(await command(own, state));
    const before = await handle.db.selectFrom('device').select('last_seen_at').where('id', '=', own.device.id).executeTakeFirstOrThrow();
    for (const id of denied) await expect(beat(authorization, randomUUID(), { ...heartbeat, executingCommandId: id })).rejects.toMatchObject({ status: 409, code: 'COMMAND_NOT_FOUND' });
    expect(await handle.db.selectFrom('device').select('last_seen_at').where('id', '=', own.device.id).executeTakeFirstOrThrow()).toEqual(before);
    expect(await handle.db.selectFrom('device_operation').select('key').where('device_id', '=', own.device.id).execute()).toHaveLength(2);
  });
  it('a heartbeat waiting behind device revocation sees the committed revocation and writes no receipt', async () => {
    const value = await device(), key = randomUUID(); let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { started = resolve; });
    let revokerPid = 0, heartbeatPid = 0;
    const revoking = handle.db.transaction().execute(async db => {
      revokerPid = (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db)).rows[0]!.pid;
      await control.revokeDevice(db, value.device.id, adminId, { expectedVersion: 1, reason: '合成并发退役' }); started(); await gate;
    });
    let waiting: Promise<unknown> | undefined;
    try {
      await Promise.race([ready, revoking]);
      waiting = handle.db.transaction().execute(async db => { heartbeatPid = (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db)).rows[0]!.pid; return control.heartbeatDevice(db, value.authorization, key, heartbeat); });
      const observed = waiting.then(() => ({ accepted: true }), error => ({ accepted: false, error }));
      await expect.poll(async () => heartbeatPid && (await handle.pool.query<{ blockers: number[] }>('select pg_blocking_pids($1) as blockers', [heartbeatPid])).rows[0]!.blockers.includes(revokerPid), { timeout: 5000 }).toBe(true);
      release(); await revoking; expect(await observed).toMatchObject({ accepted: false, error: { code: 'DEVICE_REVOKED' } });
      expect(await handle.db.selectFrom('device_operation').select('key').where('device_id', '=', value.device.id).execute()).toHaveLength(0);
      expect(await handle.db.selectFrom('device').select('last_seen_at').where('id', '=', value.device.id).executeTakeFirstOrThrow()).toEqual({ last_seen_at: null });
    } finally { release(); await Promise.allSettled([revoking, ...(waiting ? [waiting] : [])]); }
  });
  it('stored pairing and device identities cannot be rewritten, revoked clients cannot authenticate, receipts are append-only', async () => {
    const value = await device(); await beat(value.authorization);
    await expect(handle.db.updateTable('device').set({ secret_digest: digest('synthetic-changed') }).where('id', '=', value.device.id).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(handle.db.updateTable('device_pairing').set({ claim_key: randomUUID() }).where('id', '=', value.claim.pairing.id).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(handle.db.deleteFrom('device_operation').where('device_id', '=', value.device.id).execute()).rejects.toThrow();
    await expect(control.authenticateDevice(handle.db, `Bearer ${value.claim.input.clientSecret}`)).rejects.toMatchObject({ code: 'DEVICE_AUTH_REQUIRED' });
    await expect(control.authenticateDevice(handle.db, `Device ${value.device.id}.${randomBytes(32).toString('base64url')}`)).rejects.toMatchObject({ code: 'DEVICE_AUTH_REQUIRED' });
    await handle.db.transaction().execute(db => control.revokeDevice(db, value.device.id, adminId, { expectedVersion: 1, reason: '合成撤销设备' }));
    await expect(control.authenticateDevice(handle.db, value.authorization, false)).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
    await expect(handle.db.updateTable('device').set({ revoked_at: null, revoked_by: null }).where('id', '=', value.device.id).execute()).rejects.toMatchObject({ code: '23514' });
  });
});
