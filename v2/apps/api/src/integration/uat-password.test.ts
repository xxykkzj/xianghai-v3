import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, afterAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { createApplication } from '../application.js';
import { hashUatPassword } from '../uat-password-config.js';
const origin = 'https://synthetic-uat.example.test', password = 'synthetic-password-for-tests-only';
const staffId = randomUUID(), expiredId = randomUUID(), disabledId = randomUUID();
let handle: Awaited<ReturnType<typeof createApplication>>, closed: Awaited<ReturnType<typeof createApplication>>;
const logs: unknown[] = [];
beforeAll(async () => {
  const hashed = await hashUatPassword(password);
  const accounts = [
    { username: 'synthetic-admin', staffId, expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(), ...hashed },
    { username: 'synthetic-expired', staffId: expiredId, expiresAt: '2000-01-01T00:00:00.000Z', ...hashed },
    { username: 'synthetic-disabled', staffId: disabledId, expiresAt: '2099-01-01T00:00:00.000Z', ...hashed },
  ];
  handle = await createApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: true, uatPasswords: { version: 1, accounts }, logSink: value => logs.push(value) });
  closed = await createApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: true });
  for (const id of [staffId, expiredId, disabledId]) {
    await handle.runtime.db.insertInto('staff').values({ id, name: '合成密码登录管理员', status: id === disabledId ? 'DISABLED' : 'ACTIVE' }).execute();
    await handle.runtime.db.insertInto('staff_role').values({ staff_id: id, role: 'ADMIN' }).execute();
  }
});
beforeEach(async () => { await sql`DELETE FROM uat_password_rate`.execute(handle.runtime.db); });
afterAll(async () => { await handle?.close(); await closed?.close(); });
const login = (username = 'synthetic-admin', value = password, target = handle, source = origin) => target.app.inject({ method: 'POST', url: '/api/auth/uat-password/login', headers: { origin: source, 'idempotency-key': randomUUID() }, payload: { username, password: value } });
const cookies = (r: Awaited<ReturnType<typeof login>>) => r.cookies.map(c => c.name + '=' + c.value).join('; ');
describe('IAM-01 IAM-02 IAM-04 UAT password real HTTP/PG authentication', () => {
  it('defaults off, rejects cross-origin and never enables the cloud development login route', async () => {
    expect((await closed.app.inject('/api/auth/uat-password/config')).json()).toEqual({ configured: false });
    expect((await login('synthetic-admin', password, closed)).statusCode).toBe(503);
    expect((await login('synthetic-admin', password, handle, 'https://foreign.example.test')).statusCode).toBe(403);
    expect((await handle.app.inject('/api/dev/identities')).statusCode).toBe(404);
  });
  it('rejects wrong, unknown, expired and disabled with the same message and no session', async () => {
    const values = [await login('synthetic-admin', 'wrong'), await login('synthetic-unknown'), await login('synthetic-expired'), await login('synthetic-disabled')];
    for (const r of values) { expect(r.statusCode, r.body).toBe(401); expect(r.json()).toMatchObject({ code: 'UAT_LOGIN_INVALID' }); expect(r.cookies).toHaveLength(0); }
    expect(JSON.stringify(logs)).not.toContain(password);
    expect(JSON.stringify(logs)).not.toContain('synthetic-unknown');
  });
  it('sets secure cookies, reuses core admin permissions, observes role removal and logout immediately', async () => {
    const r = await login(); expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ staff: { id: staffId }, roles: ['ADMIN'] });
    expect(r.cookies).toHaveLength(2);
    for (const c of r.cookies) { expect(c.httpOnly).toBe(true); expect(c.secure).toBe(true); expect(c.sameSite).toBe('Strict'); }
    const cookie = cookies(r);
    expect((await handle.app.inject({ url: '/api/staff', headers: { cookie } })).statusCode).toBe(200);
    await handle.runtime.db.deleteFrom('staff_role').where('staff_id', '=', staffId).execute();
    expect((await handle.app.inject({ url: '/api/staff', headers: { cookie } })).statusCode).toBe(403);
    await handle.runtime.db.insertInto('staff_role').values({ staff_id: staffId, role: 'ADMIN' }).execute();
    const loggedOut = await handle.app.inject({ method: 'POST', url: '/api/logout', headers: { cookie, origin, 'x-csrf-token': r.json<{ csrfToken: string }>().csrfToken, 'idempotency-key': randomUUID() } });
    expect(loggedOut.statusCode, loggedOut.body).toBe(200);
    expect((await handle.app.inject({ url: '/api/session', headers: { cookie } })).statusCode).toBe(401);
    const sessions = await handle.runtime.db.selectFrom('session').selectAll().where('staff_id', '=', staffId).execute();
    for (const c of r.cookies) expect(JSON.stringify(sessions)).not.toContain(c.value);
    expect(JSON.stringify(sessions)).not.toContain(password);
  });
  it('persists and atomically enforces account limits across independent API processes', async () => {
    const second = await createApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: true, uatPasswords: handle.runtime.uatPasswords });
    try {
      const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => login('synthetic-admin', 'wrong', i % 2 ? second : handle)));
      expect(responses.filter(r => r.statusCode === 401)).toHaveLength(10);
      expect(responses.filter(r => r.statusCode === 429)).toHaveLength(2);
      expect((await login()).statusCode).toBe(429);
      await sql`UPDATE uat_password_rate SET window_start = clock_timestamp() - interval '16 minutes'`.execute(handle.runtime.db);
      expect((await login()).statusCode).toBe(201);
    } finally { await second.close(); }
  });
  it('bounds unknown-name state and enforces a global budget before password hashing', async () => {
    for (let i = 0; i < 11; i++) await login('unknown-' + i);
    expect((await sql<{ count: string }>`SELECT count(*) AS count FROM uat_password_rate`.execute(handle.runtime.db)).rows[0]?.count).toBe('2');
    await sql`UPDATE uat_password_rate SET attempts = 100 WHERE bucket = 'global'`.execute(handle.runtime.db);
    expect((await login()).statusCode).toBe(429);
  });
  it('does not let names already rejected by their own budget drain the global budget', async () => {
    for (let i = 0; i < 100; i++) await login('unknown-' + i, 'wrong');
    const rows = (await sql<{ bucket: string; attempts: number }>`SELECT bucket, attempts FROM uat_password_rate ORDER BY bucket`.execute(handle.runtime.db)).rows;
    expect(rows).toEqual([{ bucket: 'global', attempts: 10 }, { bucket: 'unknown', attempts: 10 }]);
    expect((await login()).statusCode).toBe(201);
  });
  it('bounds session expiry to account expiry and rejects later staff disable', async () => {
    const account = handle.runtime.uatPasswords!.accounts[0]!;
    const original = account.expiresAt;
    account.expiresAt = new Date(Date.now() + 60_000).toISOString();
    try {
      const r = await login(); expect(r.statusCode).toBe(201);
      const rows = await handle.runtime.db.selectFrom('session').select('expires_at').where('staff_id', '=', staffId).orderBy('created_at', 'desc').execute();
      expect(rows[0]!.expires_at.toISOString()).toBe(account.expiresAt);
      await handle.runtime.db.updateTable('staff').set({ status: 'DISABLED' }).where('id', '=', staffId).execute();
      expect((await handle.app.inject({ url: '/api/session', headers: { cookie: cookies(r) } })).statusCode).toBe(403);
      expect((await login()).statusCode).toBe(401);
    } finally { account.expiresAt = original; await handle.runtime.db.updateTable('staff').set({ status: 'ACTIVE' }).where('id', '=', staffId).execute(); }
  });
});
