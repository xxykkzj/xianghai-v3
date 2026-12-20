import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from '@hms/db';
import type { FastifyRequest } from 'fastify';
import { capabilitiesForRoles } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { authenticate, sessionDto } from './authentication.js';
import { ApiFailure } from './errors.js';
import { digest } from './security.js';
import { passwordDigest } from './uat-password-config.js';
import { idempotent, type Outcome } from './mutations.js';

export function requireAccounts(runtime: Runtime) { if (!runtime.accountsEnabled) throw new ApiFailure(503, 'ACCOUNT_UNAVAILABLE'); }
export async function accountBudget(runtime: Runtime, bucket: string, maximum = 10, seconds = 900) {
  const result = await sql`INSERT INTO account_rate(bucket,window_start,attempts) VALUES (${bucket},clock_timestamp(),1)
    ON CONFLICT (bucket) DO UPDATE SET
      window_start = CASE WHEN account_rate.window_start <= clock_timestamp() - ${seconds} * interval '1 second' THEN clock_timestamp() ELSE account_rate.window_start END,
      attempts = CASE WHEN account_rate.window_start <= clock_timestamp() - ${seconds} * interval '1 second' THEN 1 ELSE account_rate.attempts + 1 END
    WHERE account_rate.window_start <= clock_timestamp() - ${seconds} * interval '1 second' OR account_rate.attempts < ${maximum}
    RETURNING bucket`.execute(runtime.db);
  if (!result.rows.length) throw new ApiFailure(429, 'ACCOUNT_RATE_LIMITED');
}
export async function verifyAccountPassword(password: string, account?: { password_salt: string; password_hash: string }) {
  const value = await passwordDigest(password, account?.password_salt ?? '0'.repeat(32));
  return timingSafeEqual(value, Buffer.from(account?.password_hash ?? '0'.repeat(64), 'hex')) && account !== undefined;
}
export async function revokeAccountSessions(db: Kysely<Database>, target: string) { await sql`SELECT revoke_employee_sessions(${target}::uuid)`.execute(db); }
export async function issueAccountSession(db: Kysely<Database>, staffId: string, requestId: string, source: string) {
  const staff = await db.selectFrom('staff').selectAll().where('id','=',staffId).forUpdate().executeTakeFirst();
  if (!staff || staff.status !== 'ACTIVE') throw new ApiFailure(401, 'ACCOUNT_LOGIN_INVALID');
  const now = (await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(db)).rows[0]!.now;
  const token = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex'), sessionId = randomUUID();
  await db.insertInto('session').values({ id: sessionId, staff_id: staffId, token_hash: digest(token), csrf_hash: digest(csrf), created_at: now, expires_at: new Date(now.getTime() + 8 * 3600000) }).execute();
  await db.insertInto('audit_event').values({ actor_id: staffId, action: 'session.login', entity_type: 'session', entity_id: sessionId, before_after: { source }, request_id: requestId }).execute();
  const roles = (await db.selectFrom('staff_role').select('role').where('staff_id','=',staffId).orderBy('role').execute()).map(row=>row.role);
  return { token, csrf, maxAge: 8 * 3600, body: sessionDto({ id: staffId, sessionId, name: staff.name, roles, csrf }) };
}
export async function accountMutation(runtime: Runtime, request: FastifyRequest, target: string, operation: string, input: unknown, admin: boolean,
  perform: (db: Kysely<Database>, actorId: string) => Promise<Outcome>): Promise<Outcome> {
  if (operation !== 'account.logout-all') requireAccounts(runtime);
  const initial = request.actor, key = request.headers['idempotency-key'];
  if (!initial || typeof key !== 'string') throw new ApiFailure(401,'AUTH_REQUIRED');
  return runtime.db.transaction().execute(async db => {
    if (admin) await sql`SELECT pg_advisory_xact_lock(hashtextextended('hms.account.admin',0))`.execute(db);
    await db.selectFrom('staff').select('id').where('id','in',[...new Set([initial.id,target])].sort()).orderBy('id').forUpdate().execute();
    const actor = await authenticate(db,request);
    if ((admin && !capabilitiesForRoles(actor.roles).includes('staff.manage')) || (!admin && actor.id !== target)) throw new ApiFailure(403,'FORBIDDEN');
    // Receipts are replayable, so a password digest stored there could be dictionary-tested.
    const fingerprint = createHmac('sha256',actor.csrf).update(JSON.stringify(input)).digest('hex');
    return idempotent(db,actor.id,operation,key,{ fingerprint },()=>perform(db,actor.id));
  });
}
