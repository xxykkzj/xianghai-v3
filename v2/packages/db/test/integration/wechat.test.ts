import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';

const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
const hash = () => randomBytes(32).toString('hex');
async function isolated(body: (c: PoolClient) => Promise<void>) {
  const c = await handle.pool.connect();
  try { await c.query('BEGIN'); await body(c); } finally { await c.query('ROLLBACK'); c.release(); }
}
async function validate(c: PoolClient) { await c.query('SET CONSTRAINTS ALL IMMEDIATE'); await c.query('SET CONSTRAINTS ALL DEFERRED'); }
async function fixture(c: PoolClient) {
  const staff = randomUUID(), other = randomUUID(), binding = randomUUID(), openid = hash();
  await c.query("INSERT INTO staff(id,name) VALUES($1,'合成微信员工'),($2,'合成另一员工')", [staff, other]);
  await c.query('INSERT INTO wechat_binding(id,staff_id,openid_hmac) VALUES($1,$2,$3)', [binding, staff, openid]);
  return { staff, other, binding, openid };
}
async function session(c: PoolClient, binding: string | null, openid: string, revoked = false) {
  const id = randomUUID(), code = hash();
  await c.query("INSERT INTO mini_session(id,token_hash,code_hmac,openid_hmac,binding_id,purpose,expires_at,revoked_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '1 hour',CASE WHEN $7 THEN clock_timestamp() END)", [id, hash(), code, openid, binding, binding ? 'HOUSEKEEPING' : 'BIND', revoked]);
  return { id, code };
}
async function invitation(c: PoolClient, staff: string, binding: string | null = null) {
  const id = randomUUID();
  await c.query("WITH stamp AS (SELECT clock_timestamp() AS at) INSERT INTO invitation(id,staff_id,code_hmac,created_by,created_at,expires_at,consumed_at,consumed_binding_id) SELECT $1,$2,$3,$2,at,at+interval '10 minutes',CASE WHEN $4::uuid IS NOT NULL THEN at END,$4 FROM stamp", [id, staff, hash(), binding]);
  return id;
}
type QueryOutcome = { state: 'COMMITTED' } | { state: 'REJECTED'; code: string; message: string };
async function transactionOutcome(c: PoolClient, body: () => Promise<void>): Promise<QueryOutcome> {
  try { await body(); await c.query('COMMIT'); return { state: 'COMMITTED' }; }
  catch (error) {
    await c.query('ROLLBACK');
    if (typeof error !== 'object' || error === null || !('code' in error) || !('message' in error)) throw error;
    return { state: 'REJECTED', code: String(error.code), message: String(error.message) };
  }
}
async function blockedOrFinished(observer: PoolClient, blockedPid: number, blockerPid: number, finished: () => boolean) {
  for (let n = 0; n < 150; n++) {
    const row = await observer.query<{ blocked: boolean }>('SELECT $2::integer=ANY(pg_blocking_pids($1::integer)) AS blocked', [blockedPid, blockerPid]);
    if (row.rows[0]?.blocked) return 'BLOCKED';
    if (finished()) return 'FINISHED';
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('SYNTHETIC_WECHAT_BARRIER_TIMEOUT');
}

describe('HK-02 IAM-03 IAM-04 direct PostgreSQL credential boundaries', () => {
  it.each(['INSERT', 'PROMOTE'] as const)('IAM-04 HK-02 concurrent %s and binding revocation cannot both commit a live session on a revoked identity', async operation => {
    const setup = await handle.pool.connect(); let f: Awaited<ReturnType<typeof fixture>>; let pending: Awaited<ReturnType<typeof session>> | undefined;
    try { await setup.query('BEGIN'); f = await fixture(setup); if (operation === 'PROMOTE') pending = await session(setup, null, f.openid); await setup.query('COMMIT'); } finally { setup.release(); }
    const child = await handle.pool.connect(), parent = await handle.pool.connect(), observer = await handle.pool.connect();
    try {
      await child.query('BEGIN'); await parent.query('BEGIN');
      await child.query("SET LOCAL lock_timeout='5s'"); await parent.query("SET LOCAL lock_timeout='5s'");
      const childPid = (await child.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const parentPid = (await parent.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      if (pending) await child.query("UPDATE mini_session SET binding_id=$2,purpose='HOUSEKEEPING' WHERE id=$1", [pending.id, f!.binding]);
      else await session(child, f!.binding, f!.openid);
      // Force validation before the other transaction's change. Deferred validation alone must not permit write skew.
      await child.query('SET CONSTRAINTS ALL IMMEDIATE');
      let finished = false;
      const raced = transactionOutcome(parent, async () => {
        await parent.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f!.binding]);
        await parent.query('SET CONSTRAINTS ALL IMMEDIATE');
      }).finally(() => { finished = true; });
      const barrier = await blockedOrFinished(observer, parentPid, childPid, () => finished);
      await child.query('COMMIT'); const result = await raced;
      const broken = (await observer.query<{ count: string }>('SELECT count(*) FROM mini_session s JOIN wechat_binding b ON b.id=s.binding_id WHERE b.id=$1 AND b.revoked_at IS NOT NULL AND s.revoked_at IS NULL', [f!.binding])).rows[0]!.count;
      expect({ barrier, result, broken }).toEqual({ barrier: 'BLOCKED', result: { state: 'REJECTED', code: '23514', message: 'MINI_BINDING_MISMATCH' }, broken: '0' });
    } finally { await child.query('ROLLBACK'); await parent.query('ROLLBACK'); child.release(); parent.release(); observer.release(); }
  });

  it.each(['INSERT', 'PROMOTE'] as const)('IAM-04 HK-02 revocation first serializes a later %s before validating its binding', async operation => {
    const setup = await handle.pool.connect(); let f: Awaited<ReturnType<typeof fixture>>; let pending: Awaited<ReturnType<typeof session>> | undefined;
    try { await setup.query('BEGIN'); f = await fixture(setup); if (operation === 'PROMOTE') pending = await session(setup, null, f.openid); await setup.query('COMMIT'); } finally { setup.release(); }
    const parent = await handle.pool.connect(), child = await handle.pool.connect(), observer = await handle.pool.connect();
    try {
      await parent.query('BEGIN'); await child.query('BEGIN');
      await parent.query("SET LOCAL lock_timeout='5s'"); await child.query("SET LOCAL lock_timeout='5s'");
      const parentPid = (await parent.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const childPid = (await child.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await parent.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f!.binding]);
      await parent.query('SET CONSTRAINTS ALL IMMEDIATE');
      let finished = false;
      const raced = transactionOutcome(child, async () => {
        if (pending) await child.query("UPDATE mini_session SET binding_id=$2,purpose='HOUSEKEEPING' WHERE id=$1", [pending.id, f!.binding]);
        else await session(child, f!.binding, f!.openid);
        await child.query('SET CONSTRAINTS ALL IMMEDIATE');
      }).finally(() => { finished = true; });
      const barrier = await blockedOrFinished(observer, childPid, parentPid, () => finished);
      await parent.query('COMMIT'); const result = await raced;
      const broken = (await observer.query<{ count: string }>('SELECT count(*) FROM mini_session s JOIN wechat_binding b ON b.id=s.binding_id WHERE b.id=$1 AND b.revoked_at IS NOT NULL AND s.revoked_at IS NULL', [f!.binding])).rows[0]!.count;
      expect({ barrier, result, broken }).toEqual({ barrier: 'BLOCKED', result: { state: 'REJECTED', code: '23514', message: 'MINI_BINDING_MISMATCH' }, broken: '0' });
    } finally { await parent.query('ROLLBACK'); await child.query('ROLLBACK'); parent.release(); child.release(); observer.release(); }
  });

  it('IAM-04 HK-02 stale REPEATABLE READ cannot revoke a binding while hiding a newly committed session', async () => {
    const setup = await handle.pool.connect(); let f: Awaited<ReturnType<typeof fixture>>;
    try { await setup.query('BEGIN'); f = await fixture(setup); await setup.query('COMMIT'); } finally { setup.release(); }
    const stale = await handle.pool.connect(), fresh = await handle.pool.connect();
    try {
      await stale.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await stale.query('SELECT id FROM wechat_binding WHERE id=$1', [f!.binding]);
      await fresh.query('BEGIN'); await session(fresh, f!.binding, f!.openid); await fresh.query('COMMIT');
      const result = await transactionOutcome(stale, async () => {
        await stale.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f!.binding]);
        await stale.query('SET CONSTRAINTS ALL IMMEDIATE');
      });
      expect(result).toMatchObject({ state: 'REJECTED', code: '40001' });
      expect((await fresh.query('SELECT revoked_at FROM wechat_binding WHERE id=$1', [f!.binding])).rows[0]).toEqual({ revoked_at: null });
    } finally { await stale.query('ROLLBACK'); await fresh.query('ROLLBACK'); stale.release(); fresh.release(); }
  });

  it('IAM-04 HK-02 existing-session logout does not invert binding-first administrative revocation locks', async () => {
    const setup = await handle.pool.connect(); let f: Awaited<ReturnType<typeof fixture>>; let s: Awaited<ReturnType<typeof session>>;
    try { await setup.query('BEGIN'); f = await fixture(setup); s = await session(setup, f.binding, f.openid); await session(setup, f.binding, f.openid); await setup.query('COMMIT'); } finally { setup.release(); }
    const logout = await handle.pool.connect(), revoke = await handle.pool.connect(), observer = await handle.pool.connect();
    try {
      await logout.query('BEGIN'); await revoke.query('BEGIN');
      await logout.query("SET LOCAL lock_timeout='5s'"); await revoke.query("SET LOCAL lock_timeout='5s'");
      const logoutPid = (await logout.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const revokePid = (await revoke.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await logout.query('SELECT id FROM mini_session WHERE id=$1 FOR UPDATE', [s!.id]);
      await revoke.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f!.binding]);
      let finished = false;
      const raced = transactionOutcome(revoke, async () => {
        await revoke.query('UPDATE mini_session SET revoked_at=clock_timestamp() WHERE binding_id=$1 AND revoked_at IS NULL', [f!.binding]);
        await revoke.query('SET CONSTRAINTS ALL IMMEDIATE');
      }).finally(() => { finished = true; });
      expect(await blockedOrFinished(observer, revokePid, logoutPid, () => finished)).toBe('BLOCKED');
      // Taking a parent lock here would deadlock against the administration's binding -> session order.
      await logout.query('UPDATE mini_session SET revoked_at=clock_timestamp() WHERE id=$1', [s!.id]);
      await logout.query('COMMIT'); expect(await raced).toEqual({ state: 'COMMITTED' });
      expect((await observer.query('SELECT id FROM mini_session WHERE binding_id=$1 AND revoked_at IS NULL', [f!.binding])).rowCount).toBe(0);
      expect((await observer.query('SELECT version FROM wechat_binding WHERE id=$1', [f!.binding])).rows[0]).toEqual({ version: 1 });
    } finally { await logout.query('ROLLBACK'); await revoke.query('ROLLBACK'); logout.release(); revoke.release(); observer.release(); }
  });

  it.each(['staff', 'openid'] as const)('HK-02 IAM-03 active %s identity is unique while revoked binding history remains', async unique => isolated(async c => {
    const f = await fixture(c); await validate(c);
    await c.query('SAVEPOINT duplicate');
    await expect(c.query('INSERT INTO wechat_binding(id,staff_id,openid_hmac) VALUES($1,$2,$3)', [randomUUID(), unique === 'staff' ? f.staff : f.other, unique === 'openid' ? f.openid : hash()])).rejects.toMatchObject({ code: '23505' });
    await c.query('ROLLBACK TO SAVEPOINT duplicate');
    await c.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f.binding]);
    const replacement = randomUUID(); await c.query('INSERT INTO wechat_binding(id,staff_id,openid_hmac) VALUES($1,$2,$3)', [replacement, f.staff, f.openid]); await validate(c);
    expect((await c.query('SELECT id FROM wechat_binding WHERE staff_id=$1', [f.staff])).rowCount).toBe(2);
  }));
  it('HK-02 IAM-03 consumed invitation cannot target a binding belonging to another employee', async () => isolated(async c => {
    const f = await fixture(c); await invitation(c, f.other, f.binding); await expect(validate(c)).rejects.toThrow('INVITATION_BINDING_MISMATCH');
  }));
  it('HK-02 IAM-03 bound session must have the same openid fingerprint as its binding', async () => isolated(async c => {
    const f = await fixture(c); await session(c, f.binding, hash()); await expect(validate(c)).rejects.toThrow('MINI_BINDING_MISMATCH');
  }));
  it('HK-02 IAM-03 successful login attempt must refer to the session created from its own code', async () => isolated(async c => {
    const f = await fixture(c), s = await session(c, f.binding, f.openid);
    await c.query("INSERT INTO mini_auth_attempt(id,code_hmac,state,session_id) VALUES($1,$2,'SUCCEEDED',$3)", [randomUUID(), hash(), s.id]); await expect(validate(c)).rejects.toThrow('MINI_ATTEMPT_SESSION_MISMATCH');
  }));
  it('HK-02 IAM-03 the same one-use code cannot create two login attempts or sessions', async () => isolated(async c => {
    const f = await fixture(c), s = await session(c, f.binding, f.openid), code = hash();
    await c.query('INSERT INTO mini_auth_attempt(id,code_hmac) VALUES($1,$2)', [randomUUID(), code]); await validate(c);
    await c.query('SAVEPOINT duplicate');
    await expect(c.query('INSERT INTO mini_auth_attempt(id,code_hmac) VALUES($1,$2)', [randomUUID(), code])).rejects.toMatchObject({ code: '23505' }); await c.query('ROLLBACK TO SAVEPOINT duplicate');
    await expect(c.query("INSERT INTO mini_session(id,token_hash,code_hmac,openid_hmac,purpose,expires_at) VALUES($1,$2,$3,$4,'BIND',clock_timestamp()+interval '1 hour')", [randomUUID(), hash(), s.code, f.openid])).rejects.toMatchObject({ code: '23505' });
  }));
  it('IAM-04 HK-02 revocation cannot leave a live child and can atomically revoke every session', async () => isolated(async c => {
    const f = await fixture(c), first = await session(c, f.binding, f.openid), second = await session(c, f.binding, f.openid); await validate(c);
    await c.query('SAVEPOINT partial'); await c.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f.binding]); await c.query('UPDATE mini_session SET revoked_at=clock_timestamp() WHERE id=$1', [first.id]);
    await expect(validate(c)).rejects.toThrow('MINI_BINDING_MISMATCH'); await c.query('ROLLBACK TO SAVEPOINT partial');
    await c.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f.binding]); await c.query('UPDATE mini_session SET revoked_at=clock_timestamp() WHERE id=ANY($1::uuid[])', [[first.id, second.id]]); await validate(c);
    expect((await c.query('SELECT id FROM mini_session WHERE binding_id=$1 AND revoked_at IS NULL', [f.binding])).rowCount).toBe(0);
  }));
  it('IAM-04 HK-02 revoked binding and session cannot be revived and a promoted session cannot change employee', async () => isolated(async c => {
    const f = await fixture(c), s = await session(c, null, f.openid);
    await c.query("UPDATE mini_session SET binding_id=$2,purpose='HOUSEKEEPING',expires_at=expires_at+interval '7 hours' WHERE id=$1", [s.id, f.binding]); await validate(c);
    await c.query('SAVEPOINT mutation'); await expect(c.query("UPDATE mini_session SET binding_id=NULL,purpose='BIND' WHERE id=$1", [s.id])).rejects.toThrow('MINI_SESSION_IMMUTABLE'); await c.query('ROLLBACK TO SAVEPOINT mutation');
    await c.query('UPDATE mini_session SET revoked_at=clock_timestamp() WHERE id=$1', [s.id]); await c.query('UPDATE wechat_binding SET revoked_at=clock_timestamp(),revoked_by=staff_id WHERE id=$1', [f.binding]); await validate(c);
    await c.query('SAVEPOINT mutation'); await expect(c.query('UPDATE mini_session SET revoked_at=NULL WHERE id=$1', [s.id])).rejects.toThrow('MINI_SESSION_IMMUTABLE'); await c.query('ROLLBACK TO SAVEPOINT mutation');
    await expect(c.query('UPDATE wechat_binding SET revoked_at=NULL,revoked_by=NULL WHERE id=$1', [f.binding])).rejects.toThrow('WECHAT_BINDING_IMMUTABLE');
  }));
  it('IAM-04 HK-02 consumed invitation, successful attempt and their identity facts are append-only', async () => isolated(async c => {
    const f = await fixture(c), s = await session(c, f.binding, f.openid), invite = await invitation(c, f.staff, f.binding), attempt = randomUUID();
    await c.query("INSERT INTO mini_auth_attempt(id,code_hmac,state,session_id) VALUES($1,$2,'SUCCEEDED',$3)", [attempt, s.code, s.id]); await validate(c);
    const changes = [
      ['UPDATE invitation SET consumed_at=NULL,consumed_binding_id=NULL WHERE id=$1', invite, 'WECHAT_INVITATION_IMMUTABLE'],
      ["UPDATE mini_auth_attempt SET state='PENDING',session_id=NULL WHERE id=$1", attempt, 'MINI_ATTEMPT_IMMUTABLE'],
      ['UPDATE mini_session SET token_hash=$2 WHERE id=$1', s.id, 'MINI_SESSION_IMMUTABLE'],
      ['UPDATE wechat_binding SET openid_hmac=$2 WHERE id=$1', f.binding, 'WECHAT_BINDING_IMMUTABLE'],
    ] as const;
    for (const [query, id, message] of changes) { await c.query('SAVEPOINT mutation'); await expect(c.query(query, query.includes('$2') ? [id, hash()] : [id])).rejects.toThrow(message); await c.query('ROLLBACK TO SAVEPOINT mutation'); }
    for (const [table, id] of [['invitation', invite], ['mini_auth_attempt', attempt], ['mini_session', s.id], ['wechat_binding', f.binding]] as const) {
      await c.query('SAVEPOINT deletion'); await expect(c.query(`DELETE FROM ${table} WHERE id=$1`, [id])).rejects.toThrow('WECHAT_HISTORY_IMMUTABLE'); await c.query('ROLLBACK TO SAVEPOINT deletion');
    }
  }));
});
