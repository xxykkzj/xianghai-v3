import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, afterAll, afterEach, describe, expect, inject, it, vi } from 'vitest';
import { operationsHealthSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { markUnusedStay } from '../stay-operations.js';
import { createRuntime } from '../runtime.js';
import { runStayRules } from '../stay-rules.js';
import { handle, fixture as createFixture, current, command, actor } from './stay-test-fixtures.js';

const ownedIds: string[] = [];
async function fixture() { const f = await createFixture(); ownedIds.push(f.id); return f; }
let runtime: Awaited<ReturnType<typeof createRuntime>>;
const logs: Record<string, unknown>[] = [];
const privateError = 'synthetic-private-error-do-not-persist';
const at = new Date('2099-06-01T14:00:00Z');
beforeAll(async () => {
  runtime = await createRuntime({ connectionString: inject('databaseUrl'), origin: 'http://127.0.0.1:5173', secureCookies: false, outboxQueue: `rule-failures-${randomUUID()}`, logSink: entry => logs.push(entry) });
  await handle.db.updateTable('stay_settings').set({ no_show_enabled: true, no_show_local_time: '22:00', overdue_auto_checkout_enabled: false }).where('singleton', '=', true).execute();
});
afterAll(async () => runtime?.close());
afterEach(async () => {
  vi.restoreAllMocks();
  await removeFailure();
  await sql`drop function if exists synthetic_failure_record_error() cascade`.execute(handle.db);
  if (runtime && ownedIds.length) await runStayRules(runtime, new Date(at.getTime() + 120_000), ownedIds.splice(0));
});
async function failSubject(subjectId: string) {
  await sql`create function synthetic_rule_failure() returns trigger language plpgsql as $$ begin if exists (select 1 from room_stay_occupant target join room_stay_occupant affected on affected.room_stay_id=target.room_stay_id where target.id::text=TG_ARGV[0] and affected.id=new.subject_id) then raise exception 'synthetic-private-error-do-not-persist' using errcode = '23514'; end if; return new; end $$`.execute(handle.db);
  await sql.raw(`create trigger synthetic_rule_failure before insert on stay_rule_execution for each row execute function synthetic_rule_failure('${subjectId}')`).execute(handle.db);
}
async function failures(id: string) { return handle.db.selectFrom('stay_rule_failure').selectAll().where('reservation_id', '=', id).execute(); }
async function notices(id: string) { return handle.db.selectFrom('outbox').selectAll().where('topic', '=', 'stay.rule.failed').where(sql<boolean>`payload->>'entityId' = ${id}`).execute(); }
async function queued(id: string) { const result = await sql<{ count: number }>`select count(*)::int as count from m0_jobs.job where name = ${runtime.outboxQueue} and data->>'eventId' = ${id}`.execute(handle.db); return result.rows[0]!.count; }
async function removeFailure() { await sql`drop function if exists synthetic_rule_failure() cascade`.execute(handle.db); }

describe('STAY-07 OPS-06 isolated durable rule failures', () => {
  it('first reservation SQL failure rolls back that order and still processes the next reservation', async () => {
    const ordered = [await fixture(), await fixture()].sort((a, b) => a.id.localeCompare(b.id));
    const bad = ordered[0]!, good = ordered[1]!, before = await current(bad.id);
    await failSubject(bad.occupants[0]!.id);
    try {
      await expect(runStayRules(runtime, at, ordered.map(f => f.id))).resolves.toMatchObject({ scanned: 2, completed: 1, failed: 1, recordingFailed: 0 });
      expect(await current(bad.id)).toEqual(before);
      expect((await current(good.id)).stays[0]!.status).toBe('NO_SHOW');
      const saved = await failures(bad.id);
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ error_code: 'PG_23514', attempts: 1, resolved_at: null });
      expect(await notices(bad.id)).toHaveLength(1);
      const reference=(await handle.db.selectFrom('reservation').select('reference').where('id','=',bad.id).executeTakeFirstOrThrow()).reference;
      expect((await notices(bad.id))[0]?.payload).toMatchObject({reservationReference:reference,ruleName:'未到处理'});
      expect(await queued(saved[0]!.id)).toBe(1);
      expect(await handle.db.selectFrom('stay_rule_execution').select('id').where('subject_id', 'in', bad.occupants.map(o => o.id)).execute()).toEqual([]);
      expect(await handle.db.selectFrom('bed_hold').select('id').where('room_stay_id', '=', bad.stay).where('active', '=', true).execute()).toHaveLength(2);
      const audit = await handle.db.selectFrom('audit_event').selectAll().where('entity_id', '=', bad.id).execute();
      expect(JSON.stringify({ saved, notices: await notices(bad.id), audit, logs })).not.toContain(privateError);
    } finally { await removeFailure(); }
  });
});


it('OPS-06 repeated and concurrent rule failures share one durable alert and repair resolves that record', async () => {
  const f = await fixture(); await failSubject(f.occupants[0]!.id);
  try {
    await runStayRules(runtime, at, [f.id]);
    await Promise.all([runStayRules(runtime, at, [f.id]), runStayRules(runtime, at, [f.id])]);
    const saved = await failures(f.id);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ attempts: 3, notification_attempts: 1, resolved_at: null });
    expect(await notices(f.id)).toHaveLength(1);
    expect(await queued(saved[0]!.id)).toBe(1);
  } finally { await removeFailure(); }
  await runStayRules(runtime, new Date(at.getTime() + 60_000), [f.id]);
  expect((await current(f.id)).stays[0]!.status).toBe('NO_SHOW');
  const repaired = await failures(f.id);
  expect(repaired).toHaveLength(1);
  expect(repaired[0]!.resolved_at).not.toBeNull();
  expect(await queued(repaired[0]!.id)).toBe(1);
});

it('OPS-06 failed alert enqueue still persists failure and retries the same outbox on the next round', async () => {
  const f = await fixture(); await failSubject(f.occupants[0]!.id);
  const send = vi.spyOn(runtime.boss, 'send').mockResolvedValue(null);
  try {
    await expect(runStayRules(runtime, at, [f.id])).resolves.toMatchObject({ failed: 1, recordingFailed: 0 });
    const saved = await failures(f.id);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ notification_attempts: 1, notification_queued_at: null });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await notices(f.id))[0]).toMatchObject({ id: saved[0]!.id, state: 'FAILED', last_error: 'RULE_NOTIFICATION_ENQUEUE_FAILED' });
    send.mockRestore();
    await runStayRules(runtime, at, [f.id]);
    const retried = (await failures(f.id))[0]!;
    expect(retried).toMatchObject({ id: saved[0]!.id, attempts: 2, notification_attempts: 2 });
    expect(retried.notification_queued_at).not.toBeNull();
    expect(await notices(f.id)).toHaveLength(1);
    expect(await queued(retried.id)).toBe(1);
  } finally { send.mockRestore(); await removeFailure(); }
});

it('OPS-06 alert enqueue attempts are bounded to five and at most once per failure per round', async () => {
  const f = await fixture(); await failSubject(f.occupants[0]!.id);
  const send = vi.spyOn(runtime.boss, 'send').mockResolvedValue(null);
  try {
    for (let round = 1; round <= 7; round++) {
      await runStayRules(runtime, at, [f.id]);
      expect((await failures(f.id))[0]).toMatchObject({ attempts: round, notification_attempts: Math.min(round, 5) });
      expect(send).toHaveBeenCalledTimes(Math.min(round, 5));
    }
    expect(await notices(f.id)).toHaveLength(1);
  } finally { send.mockRestore(); await removeFailure(); }
});

it('STAY-05 OPS-06 manual unused resolution closes unresolved failures even without active stays', async () => {
  const f = await fixture(); await failSubject(f.occupants[0]!.id);
  try { await runStayRules(runtime, at, [f.id]); } finally { await removeFailure(); }
  const reservation = await current(f.id);
  await command(db => markUnusedStay(db, f.id, f.stay, actor, { expectedVersion: reservation.version, reason: '合成人工处理规则失败', occurrence: { kind: 'NOW' } }, at));
  expect((await current(f.id)).stays[0]!.status).toBe('UNUSED');
  await runStayRules(runtime, new Date(at.getTime() + 60_000), [f.id]);
  expect((await failures(f.id))[0]!.resolved_at).not.toBeNull();
});

it('OPS-06 failure recording failure does not starve later reservations and ends with a fixed safe error', async () => {
  const ordered = [await fixture(), await fixture()].sort((a, b) => a.id.localeCompare(b.id));
  const bad = ordered[0]!, good = ordered[1]!;
  await failSubject(bad.occupants[0]!.id);
  await sql`create function synthetic_failure_record_error() returns trigger language plpgsql as $$ begin raise exception 'synthetic-private-error-do-not-persist' using errcode = '23514'; end $$`.execute(handle.db);
  await sql`create trigger synthetic_failure_record_error before insert on stay_rule_failure for each row execute function synthetic_failure_record_error()`.execute(handle.db);
  try {
    await expect(runStayRules(runtime, at, ordered.map(f => f.id))).rejects.toThrow('RULE_FAILURE_RECORD_FAILED');
    expect((await current(good.id)).stays[0]!.status).toBe('NO_SHOW');
    expect((await current(bad.id)).stays[0]!.status).toBe('RESERVED');
    expect(await failures(bad.id)).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain(privateError);
  } finally { await sql`drop function synthetic_failure_record_error() cascade`.execute(handle.db); await removeFailure(); }
});

it('OPS-06 IAM-02 health is admin-only and returns unresolved counts with safe timestamps', async () => {
  const f = await fixture(); await failSubject(f.occupants[0]!.id);
  await runStayRules(runtime, at, [f.id]);
  const app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin: 'http://127.0.0.1:5173', secureCookies: false, developmentKey: 'synthetic-rule-failure-health-login-key' });
  async function login(staffId: string) {
    const response = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin: 'http://127.0.0.1:5173', 'idempotency-key': randomUUID() }, payload: { staffId } });
    expect(response.statusCode).toBe(201);
    return response.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  }
  try {
    expect((await app.app.inject({ url: '/api/operations/health' })).statusCode).toBe(401);
    for (const staff of ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']) {
      expect((await app.app.inject({ url: '/api/operations/health', headers: { cookie: await login(staff) } })).statusCode).toBe(403);
    }
    const response = await app.app.inject({ url: '/api/operations/health', headers: { cookie: await login(actor) } });
    expect(response.statusCode).toBe(200);
    const body = operationsHealthSchema.parse(response.json());
    const unresolved = await handle.db.selectFrom('stay_rule_failure').selectAll().where('resolved_at', 'is', null).execute();
    expect(body.stayRules.unresolvedFailures).toBe(unresolved.length);
    const latest = unresolved.map(row => row.last_seen_at).sort((a, b) => b.getTime() - a.getTime())[0]?.toISOString() ?? null;
    expect(body.stayRules.latestFailureAt).toBe(latest);
    expect(Object.keys(body.stayRules).sort()).toEqual(['latestFailureAt', 'unresolvedFailures']);
    expect(response.body).not.toContain(privateError);
  } finally { await app.close(); }
});
