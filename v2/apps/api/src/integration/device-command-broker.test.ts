import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { DeskResponseSchema } from '@hms/contracts';
import * as control from '../device-control.js';
import { claimCommandOnce, expireCommandClaims, recordDeviceCommandResult } from '../device-command-broker.js';
import { digest } from '../security.js';
const actorId = '00000000-0000-4000-8000-000000000002';
const adminId = '00000000-0000-4000-8000-000000000001';
let handle: ReturnType<typeof createDatabase>;
beforeAll(() => { handle = createDatabase(inject('databaseUrl')); });
afterAll(async () => handle?.destroy());
async function paired() {
  const building = randomUUID(); await handle.db.insertInto('building').values({ id: building, name: `合成命令楼-${syntheticLabel(building)}`, key_mode: 'NONE' }).execute();
  const created = await handle.db.transaction().execute(db => control.createDesk(db, adminId, { name: `合成命令桌-${syntheticLabel()}`, buildingIds: [building], staffIds: [actorId] }));
  const desk = DeskResponseSchema.parse(created.body).desk, code = randomBytes(32).toString('base64url'), secret = randomBytes(32).toString('base64url');
  await handle.db.insertInto('device_pairing').values({ id: randomUUID(), desk_id: desk.id, created_by: adminId, code_digest: digest(`device-pairing:v1:${code}`), created_at: sql<Date>`statement_timestamp()`, expires_at: sql<Date>`statement_timestamp()+interval '10 minutes'` }).execute();
  const { device } = await handle.db.transaction().execute(db => control.pairDevice(db, { pairingCode: code, clientSecret: secret, programVersion: '0.8.0' }, randomUUID()));
  await handle.db.transaction().execute(db => control.heartbeatDevice(db, `Device ${device.id}.${secret}`, randomUUID(), { programVersion: '0.8.0', adapterState: 'READY', executingCommandId: null }));
  return { desk, device, authorization: `Device ${device.id}.${secret}` };
}
async function command(value: Awaited<ReturnType<typeof paired>>) {
  const id = randomUUID(); await handle.db.insertInto('device_command').values({ id, desk_id: value.desk.id, target_device_id: value.device.id, actor_id: actorId, room_id: null, room_stay_id: null, key_card_id: null, kind: 'READ', payload: { kind: 'READ' }, context: {} }).execute(); return id;
}
const failedRead = { kind: 'READ' as const, outcome: 'FAILED' as const, errorCode: 'NO_CARD' as const, card: null };
const claim = (value: Awaited<ReturnType<typeof paired>>, key = randomUUID()) => claimCommandOnce(handle.db, value.authorization, key, true);
describe('DEV-05 KEY-05 durable device command broker with real PostgreSQL', () => {
  it('concurrent polls lease once, and neither the original key nor another key redelivers a claimed command', async () => {
    const value = await paired(), id = await command(value), key = randomUUID();
    const leases = await Promise.all([claim(value, key), claim(value)]);
    expect(leases.filter(v => v.command?.id === id)).toHaveLength(1);
    expect(await claim(value, key)).toEqual({ command: null }); expect(await claim(value)).toEqual({ command: null });
    const row = await handle.db.selectFrom('device_command').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.state).toBe('CLAIMED'); expect(row.unknown_after!.valueOf() - row.claimed_at!.valueOf()).toBe(360000);
  });
  it('one in-flight physical command prevents the next lease, while exact duplicate reports change nothing', async () => {
    const value = await paired(), first = await command(value); await claim(value); const second = await command(value);
    expect(await claim(value)).toEqual({ command: null });
    const key = randomUUID(); expect(await recordDeviceCommandResult(handle.db, value.authorization, first, key, failedRead)).toEqual({ accepted: true });
    expect(await recordDeviceCommandResult(handle.db, value.authorization, first, key, failedRead)).toEqual({ accepted: true });
    expect(await recordDeviceCommandResult(handle.db, value.authorization, first, randomUUID(), failedRead)).toEqual({ accepted: true });
    expect(await handle.db.selectFrom('device_command_result').selectAll().where('command_id', '=', first).execute()).toHaveLength(1);
    expect((await claim(value)).command?.id).toBe(second);
  });
  it('timeout becomes unknown, never re-leases, and can receive a late first physical report', async () => {
    const value = await paired(), id = await command(value); const leased = await claim(value);
    await handle.db.transaction().execute(db => expireCommandClaims(db, value.device.id, new Date(Date.parse(leased.command!.unknownAfter) + 1)));
    expect((await handle.db.selectFrom('device_command').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state).toBe('UNKNOWN');
    expect(await claim(value)).toEqual({ command: null });
    const readId = await command(value); expect((await claim(value)).command?.id).toBe(readId);
    await recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), failedRead);
    expect((await handle.db.selectFrom('device_command').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state).toBe('FAILED');
  });
  it('contradictory and wrong-kind reports reject, keeping the first terminal physical evidence immutable', async () => {
    const value = await paired(), id = await command(value); await claim(value);
    await expect(recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), { kind: 'CHECKOUT', outcome: 'SUCCESS', errorCode: null })).rejects.toMatchObject({ code: 'COMMAND_RESULT_MISMATCH' });
    await recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), failedRead);
    await expect(recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), { ...failedRead, errorCode: 'ENCODER_OFFLINE' })).rejects.toMatchObject({ code: 'COMMAND_RESULT_CONFLICT' });
    await expect(handle.db.updateTable('device_command_result').set({ result: {} }).where('command_id', '=', id).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(handle.db.updateTable('device_command').set({ state: 'PENDING' }).where('id', '=', id).execute()).rejects.toMatchObject({ code: '23514' });
  });
  it('other devices cannot report or claim the target, and revoked devices cannot replay accepted results', async () => {
    const value = await paired(), other = await paired(), id = await command(value); await claim(value);
    expect(await claim(other)).toEqual({ command: null });
    await expect(recordDeviceCommandResult(handle.db, other.authorization, id, randomUUID(), failedRead)).rejects.toMatchObject({ code: 'COMMAND_NOT_FOUND' });
    const key = randomUUID(); await recordDeviceCommandResult(handle.db, value.authorization, id, key, failedRead);
    await handle.db.transaction().execute(db => control.revokeDevice(db, value.device.id, adminId, { expectedVersion: 1, reason: '合成命令设备退役' }));
    await expect(recordDeviceCommandResult(handle.db, value.authorization, id, key, failedRead)).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
  });
  it('pending commands cannot be reported and removed desk assignments cancel the pending intent before execution', async () => {
    const value = await paired(), id = await command(value);
    await expect(recordDeviceCommandResult(handle.db, value.authorization, id, randomUUID(), failedRead)).rejects.toMatchObject({ code: 'COMMAND_NOT_CLAIMED' });
    await handle.db.deleteFrom('device_desk_staff').where('desk_id', '=', value.desk.id).where('staff_id', '=', actorId).execute();
    expect(await claim(value)).toEqual({ command: null });
    expect(await handle.db.selectFrom('device_command').select(['state', 'business_state', 'business_error']).where('id', '=', id).executeTakeFirstOrThrow()).toEqual({ state: 'FAILED', business_state: 'NO_CHANGE', business_error: 'DEVICE_DESK_FORBIDDEN' });
    expect(await handle.db.selectFrom('device_command_result').select('command_id').where('command_id', '=', id).execute()).toHaveLength(0);
  });
});
