import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyRequest } from 'fastify';
import { DINGTALK_REAUTHENTICATE_MESSAGE, IdSchema, type DingTalkExchangeInput, type DingTalkFlow, type DingTalkExchangeResponse } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { digest, equalDigest } from './security.js';
import { sessionDto } from './authentication.js';
import type { Runtime } from './runtime.js';
export const DINGTALK_BROWSER_COOKIE = 'hms_dingtalk_browser';
function service(runtime: Runtime) { if (!runtime.dingtalk) throw new ApiFailure(503, 'DINGTALK_UNAVAILABLE'); return runtime.dingtalk; }
function operation(request: FastifyRequest) { const key = IdSchema.safeParse(request.headers['idempotency-key']); if (!key.success) throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED'); return key.data; }
export async function createDingTalkChallenge(runtime: Runtime, request: FastifyRequest, flow: DingTalkFlow) {
 const configured = service(runtime), id = operation(request);
 const state = randomBytes(32).toString('hex'), browser = randomBytes(32).toString('hex');
 const now = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(runtime.db)).rows[0]!.now, expiresAt = new Date(now.getTime() + 300000);
 const inserted = await runtime.db.transaction().execute(async db => {
  const row = await db.insertInto('dingtalk_login_challenge').values({ id, scope_id: configured.scopeId, flow, state_hash: digest(state), browser_hash: digest(browser),
   redirect_uri: flow === 'PC_OAUTH' ? configured.redirectUri : null, created_at: now, expires_at: expiresAt }).onConflict(oc => oc.column('id').doNothing()).returning('id').executeTakeFirst();
  if (row) await db.insertInto('audit_event').values({ actor_id: null, action: 'session.challenge.created', entity_type: 'dingtalk_login_challenge', entity_id: id, before_after: { flow }, request_id: request.id }).execute();
  return row;
 });
 if (!inserted) throw new ApiFailure(409, 'DINGTALK_REAUTHENTICATE');
 return { browser, body: { challenge: { id, flow, state, expiresAt: expiresAt.toISOString(), authorizationUrl: flow === 'PC_OAUTH' ? configured.authorizationUrl(state) : null } } };
}
const reauthenticate = (): { status: number; body: DingTalkExchangeResponse } => ({ status: 200, body: { state: 'REAUTHENTICATE', message: DINGTALK_REAUTHENTICATE_MESSAGE } });
export async function exchangeDingTalk(runtime: Runtime, request: FastifyRequest, input: DingTalkExchangeInput): Promise<{ status: number; body: DingTalkExchangeResponse; credentials?: { token: string; csrf: string } }> {
 const configured = service(runtime), key = operation(request), browser = request.cookies[DINGTALK_BROWSER_COOKIE];
 if (!browser || !/^[a-f0-9]{64}$/.test(browser)) throw new ApiFailure(401, 'DINGTALK_REAUTHENTICATE');
 const claimed = await runtime.db.transaction().execute(async db => {
  const challenge = await db.selectFrom('dingtalk_login_challenge').selectAll().where('id', '=', input.challengeId).forUpdate().executeTakeFirst();
  const databaseNow = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(db)).rows[0]!.now;
  if (!challenge || challenge.scope_id !== configured.scopeId || !equalDigest(input.state, challenge.state_hash) || !equalDigest(browser, challenge.browser_hash)
    || challenge.expires_at <= databaseNow || (challenge.flow === 'PC_OAUTH' && challenge.redirect_uri !== configured.redirectUri)) throw new ApiFailure(401, 'DINGTALK_REAUTHENTICATE');
  const codeHash = configured.fingerprint(challenge.flow, input.code);
  const prior = await db.selectFrom('dingtalk_login_attempt').selectAll().where('id', '=', key).executeTakeFirst();
  if (prior && (prior.challenge_id !== challenge.id || prior.code_hmac !== codeHash)) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT');
  if (prior || challenge.consumed_at !== null) return null;
  await db.updateTable('dingtalk_login_challenge').set({ consumed_at: databaseNow }).where('id', '=', challenge.id).execute();
  const attempt = await db.insertInto('dingtalk_login_attempt').values({ id: key, challenge_id: challenge.id, code_hmac: codeHash, created_at: databaseNow }).onConflict(oc => oc.doNothing()).returning('id').executeTakeFirst();
  if (!attempt) {
   const concurrent = await db.selectFrom('dingtalk_login_attempt').select(['challenge_id','code_hmac']).where('id', '=', key).executeTakeFirst();
   if (concurrent && (concurrent.challenge_id !== challenge.id || concurrent.code_hmac !== codeHash)) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT');
  }
  return attempt ? { flow: challenge.flow } : null;
 });
 if (!claimed) return reauthenticate();
 try {
  // One durable claim precedes external I/O. A lost response requires a fresh handshake, never a second code exchange.
  const identity = await configured.exchange(claimed.flow, input.code);
  return await runtime.db.transaction().execute(async db => {
   await sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['dingtalk.identity', identity.corpId, identity.userId])}, 0))`.execute(db);
   let mapping = await db.selectFrom('dingtalk_identity').selectAll().where('corp_id', '=', identity.corpId).where('user_id', '=', identity.userId).executeTakeFirst();
   if (!mapping) {
    const staffId = randomUUID();
    await db.insertInto('staff').values({ id: staffId, name: redactSensitiveText(identity.displayName), dingtalk_user_id: null }).execute();
    mapping = await db.insertInto('dingtalk_identity').values({ id: randomUUID(), corp_id: identity.corpId, user_id: identity.userId, staff_id: staffId }).returningAll().executeTakeFirstOrThrow();
    await db.insertInto('audit_event').values({ actor_id: null, action: 'staff.identity.discovered', entity_type: 'staff', entity_id: staffId, before_after: { pendingRoles: true }, request_id: request.id }).execute();
   }
   const staff = await db.selectFrom('staff').selectAll().where('id', '=', mapping.staff_id).forUpdate().executeTakeFirstOrThrow();
   request.auditPrincipal = staff.id;
   if (staff.status !== 'ACTIVE') throw new ApiFailure(403, 'STAFF_DISABLED');
   const now = (await sql<{ now: Date }>`select clock_timestamp() as now`.execute(db)).rows[0]!.now;
   const token = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex'), sessionId = randomUUID();
   await db.insertInto('session').values({ id: sessionId, staff_id: staff.id, token_hash: digest(token), csrf_hash: digest(csrf), created_at: now, expires_at: new Date(now.getTime() + 8 * 3600000) }).execute();
   await db.updateTable('dingtalk_login_attempt').set({ state: 'SUCCEEDED', staff_id: staff.id, session_id: sessionId, completed_at: now }).where('id', '=', key).where('state', '=', 'PENDING').execute();
   await db.insertInto('audit_event').values({ actor_id: staff.id, action: 'session.login', entity_type: 'session', entity_id: sessionId, before_after: { source: 'DINGTALK', flow: claimed.flow }, request_id: request.id }).execute();
   const roles = (await db.selectFrom('staff_role').select('role').where('staff_id', '=', staff.id).orderBy('role').execute()).map(row => row.role);
   return { status: 201, body: { state: 'AUTHENTICATED' as const, session: sessionDto({ id: staff.id, sessionId, name: staff.name, roles, csrf }) }, credentials: { token, csrf } };
  });
 } catch (error) {
  const code = error instanceof ApiFailure ? error.code : 'INTERNAL_ERROR';
  await runtime.db.transaction().execute(async db => {
   // A new staff row may have rolled back with session insertion. Never retain a non-existent audit principal.
   if (request.auditPrincipal && !await db.selectFrom('staff').select('id').where('id', '=', request.auditPrincipal).executeTakeFirst()) delete request.auditPrincipal;
   const updated = await db.updateTable('dingtalk_login_attempt').set({ state: 'FAILED', failure_code: code, completed_at: sql<Date>`clock_timestamp()` }).where('id', '=', key).where('state', '=', 'PENDING').returning('id').executeTakeFirst();
   // Anonymous denials are recorded once by the shared bounded error filter. The attempt remains durable.
   const anonymousDenial = !request.auditPrincipal && error instanceof ApiFailure && [401, 403].includes(error.status);
   if (updated && !anonymousDenial) await db.insertInto('audit_event').values({ actor_id: request.auditPrincipal ?? null, action: 'session.login.failed', entity_type: 'dingtalk_login_attempt', entity_id: key, before_after: { code }, request_id: request.id }).execute();
  });
  throw error;
 }
}
