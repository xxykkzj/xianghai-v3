import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { digest } from './security.js';
import { sessionDto } from './authentication.js';
import { verifyUatPassword } from './uat-password-config.js';

async function admit(runtime: Runtime, bucket: string, maximum: number) {
  // Autocommit before authentication: a rejected login must not roll back its budget.
  const result = await sql<{ attempts: number }>`
    INSERT INTO uat_password_rate(bucket, window_start, attempts) VALUES (${bucket}, clock_timestamp(), 1)
    ON CONFLICT (bucket) DO UPDATE SET
      window_start = CASE WHEN uat_password_rate.window_start <= clock_timestamp() - interval '15 minutes' THEN clock_timestamp() ELSE uat_password_rate.window_start END,
      attempts = CASE WHEN uat_password_rate.window_start <= clock_timestamp() - interval '15 minutes' THEN 1 ELSE uat_password_rate.attempts + 1 END
    WHERE uat_password_rate.window_start <= clock_timestamp() - interval '15 minutes' OR uat_password_rate.attempts < ${maximum}
    RETURNING attempts`.execute(runtime.db);
  if (result.rows.length !== 1) throw new ApiFailure(429, 'UAT_LOGIN_RATE_LIMITED');
}
export async function loginUatPassword(runtime: Runtime, input: { username: string; password: string }, requestId: string) {
  if (!runtime.uatPasswords) throw new ApiFailure(503, 'UAT_LOGIN_UNAVAILABLE');
  const account = runtime.uatPasswords.accounts.find(a => a.username === input.username);
  // Specific bucket first: requests it already rejects must not drain the shared global budget.
  await admit(runtime, account ? 'account:' + digest(account.username) : 'unknown', 10);
  await admit(runtime, 'global', 100);
  const verified = await verifyUatPassword(input.password, account);
  if (!verified || !account) throw new ApiFailure(401, 'UAT_LOGIN_INVALID');
  return runtime.db.transaction().execute(async trx => {
    const staff = await trx.selectFrom('staff').selectAll().where('id', '=', account.staffId).forUpdate().executeTakeFirst();
    const now = (await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(trx)).rows[0]!.now;
    const expires = new Date(account.expiresAt);
    // A formally imported employee must never authenticate with a stale file password.
    if (await trx.selectFrom('employee_account').select('staff_id').where('staff_id', '=', account.staffId).executeTakeFirst()) throw new ApiFailure(401, 'UAT_LOGIN_INVALID');
    if (!staff || staff.status !== 'ACTIVE' || expires <= now) throw new ApiFailure(401, 'UAT_LOGIN_INVALID');
    const roles = await trx.selectFrom('staff_role').select('role').where('staff_id', '=', staff.id).orderBy('role').execute();
    const token = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex'), id = randomUUID();
    const expiresAt = new Date(Math.min(now.getTime() + 8 * 3600_000, expires.getTime()));
    await trx.insertInto('session').values({ id, staff_id: staff.id, token_hash: digest(token), csrf_hash: digest(csrf), expires_at: expiresAt }).execute();
    await trx.insertInto('audit_event').values({ actor_id: staff.id, action: 'session.login', entity_type: 'session', entity_id: id,
      before_after: { source: 'UAT_PASSWORD' }, request_id: requestId }).execute();
    return { token, csrf, maxAge: Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000)),
      body: sessionDto({ id: staff.id, sessionId: id, name: staff.name, roles: roles.map(r => r.role), csrf }) };
  });
}
