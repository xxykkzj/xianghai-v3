import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql, type KyselyPlugin } from 'kysely';
import { StaffListResponseSchema } from '@hms/contracts';
import { FoundationController } from '../controllers.js';
import { createDevelopmentApplication } from '../dev-application.js';
import { deliverOutbox, startOutboxWorker } from '../outbox.js';
import { createRuntime } from '../runtime.js';

const origin = 'http://127.0.0.1:5173';
const ids = { admin: '00000000-0000-4000-8000-000000000001', front: '00000000-0000-4000-8000-000000000002',
  cleaner: '00000000-0000-4000-8000-000000000003', pending: '00000000-0000-4000-8000-000000000004' };
const capturedLogs: Record<string, unknown>[] = [];
let handle: Awaited<ReturnType<typeof createDevelopmentApplication>>;
type Identity = { cookie: string; csrf: string };
async function login(staffId: string, key = randomUUID()): Promise<Identity> {
  const response = await handle.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': key }, payload: { staffId } });
  expect(response.statusCode).toBe(201);
  return { cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '), csrf: response.json<{ csrfToken: string }>().csrfToken };
}
async function change(identity: Identity, staffId: string, body: object, key = randomUUID()) {
  return handle.app.inject({ method: 'PUT', url: `/api/staff/${staffId}/access`, payload: body,
    headers: { origin, cookie: identity.cookie, 'x-csrf-token': identity.csrf, 'idempotency-key': key } });
}
beforeAll(async () => {
  handle = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-test-only-key-at-least-32-bytes', logSink: (entry) => { capturedLogs.push(entry); } });
});
afterAll(async () => { await handle?.close(); });

describe('M0 real PostgreSQL HTTP boundary', () => {
  it('IAM-02 IAM-04: anonymous denied; pending and housekeeping cannot read staff; cookies are httpOnly and no-store', async () => {
    expect((await handle.app.inject('/api/staff')).statusCode).toBe(401);
    for (const id of [ids.pending, ids.cleaner]) {
      const identity = await login(id);
      const session = await handle.app.inject({ url: '/api/session', headers: { cookie: identity.cookie } });
      expect(session.statusCode).toBe(200);
      expect(session.headers['cache-control']).toBe('no-store');
      const denied = await handle.app.inject({ url: '/api/staff', headers: { cookie: identity.cookie } });
      expect(denied.statusCode).toBe(403);
      expect(denied.body).not.toContain('合成管理员');
    }
    const response = await handle.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: ids.admin } });
    expect(response.cookies.every((cookie) => cookie.httpOnly && cookie.sameSite === 'Strict')).toBe(true);
  });
  it('IAM-04 INV-L: revocation and disable apply to the very next request; spoofed role headers cannot authorize', async () => {
    const admin = await login(ids.admin);
    expect((await change(admin, ids.front, { roles: ['ADMIN'], enabled: true })).statusCode).toBe(200);
    const front = await login(ids.front);
    expect((await handle.app.inject({ url: '/api/staff', headers: { cookie: front.cookie } })).statusCode).toBe(200);
    const replayKey = randomUUID();
    expect((await change(front, ids.pending, { roles: [], enabled: true }, replayKey)).statusCode).toBe(200);
    await change(admin, ids.front, { roles: ['FRONT_DESK'], enabled: true });
    expect((await change(front, ids.pending, { roles: [], enabled: true }, replayKey)).statusCode).toBe(403);
    expect((await handle.app.inject({ url: '/api/staff', headers: { cookie: front.cookie, 'x-role': 'ADMIN' } })).statusCode).toBe(403);
    await change(admin, ids.front, { roles: ['FRONT_DESK'], enabled: false });
    expect((await handle.app.inject({ url: '/api/session', headers: { cookie: front.cookie } })).statusCode).toBe(403);
    await change(admin, ids.front, { roles: ['FRONT_DESK'], enabled: true });
  });
  it('IAM-04: CSRF, cross-origin, missing key, malformed ID and unknown JSON fields fail explicitly', async () => {
    const admin = await login(ids.admin);
    for (const [headers, code] of [
      [{ origin, cookie: admin.cookie, 'idempotency-key': randomUUID() }, 'CSRF_INVALID'],
      [{ origin: 'https://untrusted.invalid', cookie: admin.cookie, 'x-csrf-token': admin.csrf, 'idempotency-key': randomUUID() }, 'CSRF_INVALID'],
      [{ origin, cookie: admin.cookie, 'x-csrf-token': admin.csrf }, 'IDEMPOTENCY_REQUIRED'],
    ] as const) {
      const response = await handle.app.inject({ method: 'PUT', url: `/api/staff/${ids.pending}/access`, headers, payload: { roles: [], enabled: true } });
      expect(response.json<{ code: string }>().code).toBe(code);
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
    }
    expect((await change(admin, 'invalid-id', { roles: [], enabled: true })).statusCode).toBe(400);
    expect((await change(admin, ids.pending, { roles: [], enabled: true, status: 'ADMIN' })).statusCode).toBe(400);
    expect((await change(admin, randomUUID(), { roles: [], enabled: true })).statusCode).toBe(404);
  });
  it('INV-G INV-H OPS-02: 16 concurrent identical writes yield one role change, audit, outbox, pg-boss job; changed payload conflicts', async () => {
    const admin = await login(ids.admin);
    const key = randomUUID();
    const before = await handle.runtime.db.selectFrom('audit_event').select(({ fn }) => fn.countAll<string>().as('n')).where('action', '=', 'staff.access.changed').executeTakeFirstOrThrow();
    const responses = await Promise.all(Array.from({ length: 16 }, () => change(admin, ids.pending, { roles: ['HOUSEKEEPING'], enabled: true }, key)));
    expect(responses.map((response) => response.statusCode)).toEqual(Array.from({ length: 16 }, () => 200));
    for (const response of responses) expect(response.json()).toEqual(responses[0]?.json());
    const after = await handle.runtime.db.selectFrom('audit_event').select(({ fn }) => fn.countAll<string>().as('n')).where('action', '=', 'staff.access.changed').executeTakeFirstOrThrow();
    expect(Number(after.n) - Number(before.n)).toBe(1);
    const cached = await handle.runtime.db.selectFrom('idempotency').selectAll().where('key', '=', key).execute();
    expect(cached).toHaveLength(1);
    const events = await handle.runtime.db.selectFrom('outbox').selectAll().where(sql<boolean>`payload->>'operationKey' = ${key}`).execute();
    expect(events).toHaveLength(1);
    const jobs = await sql<{ n: string }>`select count(*) as n from m0_jobs.job where data->>'eventId' = ${events[0]?.id}`.execute(handle.runtime.db);
    expect(Number(jobs.rows[0]?.n)).toBe(1);
    const conflict = await change(admin, ids.pending, { roles: [], enabled: true }, key);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json<{ code: string }>().code).toBe('IDEMPOTENCY_CONFLICT');
  });
  it('INV-H: outbox insertion failure rolls back roles, audit and idempotency; retry with original key succeeds', async () => {
    const admin = await login(ids.admin);
    const target = randomUUID();
    await handle.runtime.db.insertInto('staff').values({ id: target, name: '合成事务测试', dingtalk_user_id: null }).execute();
    const key = randomUUID();
    await sql.raw(`CREATE FUNCTION m0_test_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.payload->>'staffId' = '${target}' THEN RAISE EXCEPTION 'SYNTHETIC_OUTBOX_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER m0_test_fail_outbox BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION m0_test_fail_outbox()`).execute(handle.runtime.db);
    try {
      const response = await change(admin, target, { roles: ['HOUSEKEEPING'], enabled: true }, key);
      expect(response.statusCode).toBe(500);
      expect(response.body).not.toContain('SYNTHETIC_OUTBOX_FAILURE');
      expect(await handle.runtime.db.selectFrom('staff_role').selectAll().where('staff_id', '=', target).execute()).toHaveLength(0);
      expect(await handle.runtime.db.selectFrom('audit_event').selectAll().where('entity_id', '=', target).where('action', '=', 'staff.access.changed').execute()).toHaveLength(0);
      expect(await handle.runtime.db.selectFrom('idempotency').selectAll().where('key', '=', key).execute()).toHaveLength(0);
    } finally { await sql.raw('DROP TRIGGER m0_test_fail_outbox ON outbox; DROP FUNCTION m0_test_fail_outbox()').execute(handle.runtime.db); }
    expect((await change(admin, target, { roles: ['HOUSEKEEPING'], enabled: true }, key)).statusCode).toBe(200);
  });
  it('INV-H OPS-05 NTF-01: unrelated business writes remain committed and finish as SKIPPED without a fake delivery', async () => {
    const admin=await login(ids.admin),key=randomUUID();
    expect((await change(admin,ids.pending,{roles:[],enabled:true},key)).statusCode).toBe(200);
    const event=await handle.runtime.db.selectFrom('outbox').selectAll().where(sql<boolean>`payload->>'operationKey' = ${key}`).executeTakeFirstOrThrow();
    await deliverOutbox(handle.runtime,event.id);await deliverOutbox(handle.runtime,event.id);
    const persisted=await handle.runtime.db.selectFrom('outbox').selectAll().where('id','=',event.id).executeTakeFirstOrThrow();
    expect(persisted).toMatchObject({state:'SKIPPED',attempts:0,last_error:'NOTIFICATION_TOPIC_SKIPPED'});
    expect(await handle.runtime.db.selectFrom('notification_attempt').select('id').where('outbox_id','=',event.id).execute()).toEqual([]);
  });
  it('INV-H: real pg-boss worker consumes committed queue transaction', async () => {
    const outboxQueue = `hms.outbox.test.${randomUUID()}`;
    expect(handle.runtime.outboxQueue).toBe('hms.outbox');
    await expect(createRuntime({ connectionString: 'postgres://127.0.0.1:1/hms_uat_queue_override', origin,
      secureCookies: false, outboxQueue })).rejects.toThrow('OUTBOX_QUEUE_TEST_ONLY');
    const isolated = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
      developmentKey: 'synthetic-worker-only-key-at-least-32-bytes', outboxQueue });
    try {
      await startOutboxWorker(isolated.runtime);
      const signedIn = await isolated.app.inject({ method: 'POST', url: '/api/dev/login',
        headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: ids.admin } });
      expect(signedIn.statusCode).toBe(201);
      const cookie = signedIn.cookies.map((item) => `${item.name}=${item.value}`).join('; ');
      const csrf = signedIn.json<{ csrfToken: string }>().csrfToken;
      const key = randomUUID();
      const changed = await isolated.app.inject({ method: 'PUT', url: `/api/staff/${ids.pending}/access`,
        headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': key }, payload: { roles: [], enabled: true } });
      expect(changed.statusCode).toBe(200);
      const event = await isolated.runtime.db.selectFrom('outbox').select('id').where(sql<boolean>`payload->>'operationKey' = ${key}`).executeTakeFirstOrThrow();
      const jobs = await sql<{ name: string }>`select name from m0_jobs.job where data->>'eventId' = ${event.id}`.execute(isolated.runtime.db);
      expect(jobs.rows).toEqual([{ name: outboxQueue }]);
      await expect.poll(async () => (await isolated.runtime.db.selectFrom('outbox').select('state').where('id', '=', event.id).executeTakeFirstOrThrow()).state, { timeout: 10_000 }).toBe('SKIPPED');
      expect(await isolated.runtime.db.selectFrom('notification_attempt').select('id').where('outbox_id','=',event.id).execute()).toEqual([]);
    } finally {
      await isolated.close();
    }
  });
  it('OPS-01: administrator reads immutable before/after history; other roles cannot', async () => {
    const admin = await login(ids.admin);
    const target = randomUUID();
    await handle.runtime.db.insertInto('staff').values({ id: target, name: '合成历史测试', dingtalk_user_id: null }).execute();
    await change(admin, target, { enabled: true, roles: ['FRONT_DESK'] });
    await change(admin, target, { enabled: false, roles: [] });
    const history = await handle.app.inject({ url: `/api/audit/staff/${target}`, headers: { cookie: admin.cookie } });
    expect(history.statusCode).toBe(200);
    const value = history.json<{ events: { actor_id: string; before_after: object; occurred_at: string; recorded_at: string }[]; nextCursor: string | null }>();
    expect(value.events).toHaveLength(2);
    expect(value.events[0]?.before_after).toEqual({ before: { enabled: true, roles: [] }, after: { enabled: true, roles: ['FRONT_DESK'] } });
    expect(value.events[1]?.before_after).toEqual({ before: { enabled: true, roles: ['FRONT_DESK'] }, after: { enabled: false, roles: [] } });
    expect(value.events.every((event) => event.actor_id === ids.admin && event.occurred_at && event.recorded_at)).toBe(true);
    const cleaner = await login(ids.cleaner);
    expect((await handle.app.inject({ url: `/api/audit/staff/${target}`, headers: { cookie: cleaner.cookie } })).statusCode).toBe(403);
  });
  it('OPS-01: audit cursor preserves PostgreSQL microseconds and never repeats or skips a record', async () => {
    const admin = await login(ids.admin);
    const target = randomUUID();
    await handle.runtime.db.insertInto('audit_event').values(Array.from({ length: 101 }, () => ({ actor_id: ids.admin, action: 'synthetic.pagination', entity_type: 'staff', entity_id: target,
      before_after: { synthetic: true }, request_id: randomUUID(), recorded_at: '2026-10-02T00:00:00.123456Z' }))).execute();
    const first = (await handle.app.inject({ url: `/api/audit/staff/${target}`, headers: { cookie: admin.cookie } })).json<{ events: { id: string }[]; nextCursor: string }>();
    expect(first.events).toHaveLength(100);
    const second = (await handle.app.inject({ url: `/api/audit/staff/${target}?after=${first.nextCursor}`, headers: { cookie: admin.cookie } })).json<{ events: { id: string }[]; nextCursor: null }>();
    expect(second.events).toHaveLength(1);
    expect(new Set([...first.events, ...second.events].map((event) => event.id)).size).toBe(101);
    expect(second.nextCursor).toBeNull();
  });
  it('OPS-04 INV-K: real HTTP logging never records headers, query/body identity, phone or credentials', async () => {
    const admin = await login(ids.admin);
    const identity = '000000200001010000';
    const phone = '19900000000';
    await handle.app.inject({ method: 'PUT', url: `/api/staff/${ids.pending}/access?identity=${identity}`, headers: {
      origin, cookie: admin.cookie, authorization: 'Bearer synthetic-private-bearer', 'x-csrf-token': admin.csrf, 'idempotency-key': randomUUID(), 'x-request-id': identity,
    }, payload: { roles: [], enabled: true, identity, phone } });
    const logs = JSON.stringify(capturedLogs);
    for (const secret of [identity, phone, admin.csrf, 'synthetic-private-bearer', admin.cookie]) expect(logs).not.toContain(secret);
    expect(logs).toContain('VALIDATION_ERROR');
    expect((await handle.app.inject('/api/health/ready')).statusCode).toBe(200);
    const operations = await handle.app.inject({ url: '/api/operations/health', headers: { cookie: admin.cookie } });
    expect(operations.statusCode).toBe(200);
    expect(operations.json()).toHaveProperty('outbox');
  });
  it('INV-G IAM-04: response loss replays logout receipt; an ended login key cannot pretend to log in again', async () => {
    const loginKey = randomUUID();
    const identity = await login(ids.cleaner, loginKey);
    const headers = { origin, cookie: identity.cookie, 'x-csrf-token': identity.csrf, 'idempotency-key': randomUUID() };
    const first = await handle.app.inject({ method: 'POST', url: '/api/logout', headers });
    const replay = await handle.app.inject({ method: 'POST', url: '/api/logout', headers });
    expect(first.statusCode).toBe(200);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    const staleLogin = await handle.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': loginKey }, payload: { staffId: ids.cleaner } });
    expect(staleLogin.statusCode).toBe(401);
    expect(staleLogin.json<{ code: string }>().code).toBe('SESSION_EXPIRED');
    expect(staleLogin.cookies).toHaveLength(0);
    expect((await handle.app.inject({ url: '/api/session', headers: { cookie: identity.cookie } })).statusCode).toBe(401);
  });
  it('IAM-04: logout destroys server session; expiry also denies', async () => {
    const identity = await login(ids.cleaner);
    const response = await handle.app.inject({ method: 'POST', url: '/api/logout', headers: { origin, cookie: identity.cookie, 'x-csrf-token': identity.csrf, 'idempotency-key': randomUUID() } });
    expect(response.statusCode).toBe(200);
    expect((await handle.app.inject({ url: '/api/session', headers: { cookie: identity.cookie } })).statusCode).toBe(401);
    const expired = await login(ids.pending);
    await sql`update session set created_at=now()-interval '2 days', expires_at=now()-interval '1 day' where staff_id=${ids.pending}`.execute(handle.runtime.db);
    expect((await handle.app.inject({ url: '/api/session', headers: { cookie: expired.cookie } })).statusCode).toBe(401);
  });
  it('IAM-02 N4: staff listing preserves empty roles and stable order with one query as staff count grows', async () => {
    const orderedIds = [randomUUID(), randomUUID(), randomUUID()].sort();
    const [laterId, earlierId, tiedId] = orderedIds;
    if (!laterId || !earlierId || !tiedId) throw new Error('Synthetic staff IDs missing');
    await handle.runtime.db.insertInto('staff').values([
      { id: tiedId, name: '合成同日员工', status: 'ACTIVE', dingtalk_user_id: null, created_at: new Date('2020-01-01T00:00:00Z') },
      { id: laterId, name: '合成较晚员工', status: 'ACTIVE', dingtalk_user_id: null, created_at: new Date('2020-01-02T00:00:00Z') },
      { id: earlierId, name: '合成无岗停用员工', status: 'DISABLED', dingtalk_user_id: null, created_at: new Date('2020-01-01T00:00:00Z') },
    ]).execute();
    await handle.runtime.db.insertInto('staff_role').values([
      { staff_id: tiedId, role: 'HOUSEKEEPING' }, { staff_id: tiedId, role: 'ADMIN' }, { staff_id: tiedId, role: 'FRONT_DESK' },
      { staff_id: laterId, role: 'FRONT_DESK' },
    ]).execute();
    let queryCount = 0;
    const observer: KyselyPlugin = {
      transformQuery({ node }) { queryCount++; return node; },
      async transformResult({ result }) { return result; },
    };
    const controller = new FoundationController({ ...handle.runtime, db: handle.runtime.db.withPlugin(observer) });
    const first = StaffListResponseSchema.parse(await controller.staff());
    expect(queryCount).toBe(1);
    const expected = [
      { id: earlierId, name: '合成无岗停用员工', enabled: false, roles: [] },
      { id: tiedId, name: '合成同日员工', enabled: true, roles: ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'] },
      { id: laterId, name: '合成较晚员工', enabled: true, roles: ['FRONT_DESK'] },
    ];
    expect(first.staff.slice(0, 3)).toEqual(expected);
    const addedIds: string[] = Array.from({ length: 25 }, () => randomUUID());
    await handle.runtime.db.insertInto('staff').values(addedIds.map((id, index) => ({ id, name: `合成批量员工${index}`, dingtalk_user_id: null }))).execute();
    queryCount = 0;
    const second = StaffListResponseSchema.parse(await controller.staff());
    expect(queryCount).toBe(1);
    expect(second.staff).toHaveLength(first.staff.length + addedIds.length);
    expect(second.staff.slice(0, 3)).toEqual(expected);
    expect(second.staff.filter((staff) => addedIds.includes(staff.id)).every((staff) => staff.enabled && staff.roles.length === 0)).toBe(true);
    const admin = await login(ids.admin);
    const response = await handle.app.inject({ url: '/api/staff', headers: { cookie: admin.cookie } });
    expect(response.statusCode).toBe(200);
    expect(StaffListResponseSchema.parse(response.json()).staff).toEqual(second.staff);
    const cleaner = await login(ids.cleaner);
    expect((await handle.app.inject({ url: '/api/staff', headers: { cookie: cleaner.cookie } })).statusCode).toBe(403);
  });

});
