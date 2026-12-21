import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from '@hms/db';
import type { FastifyRequest } from 'fastify';
import { accountNameKey, type Role } from '@hms/contracts';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { hashUatPassword } from './uat-password-config.js';
import { accountBudget, accountMutation, issueAccountSession, requireAccounts, revokeAccountSessions, verifyAccountPassword } from './account-security.js';

export async function loginAccount(runtime: Runtime, input: { username: string; password: string }, requestId: string) {
  requireAccounts(runtime);
  const account = await runtime.db.selectFrom('employee_account').selectAll().where('username','=',input.username).executeTakeFirst();
  await accountBudget(runtime,account ? 'password:'+account.staff_id : 'password:unknown');
  await accountBudget(runtime,'password:global',100);
  if (!await verifyAccountPassword(input.password,account) || !account) throw new ApiFailure(401,'ACCOUNT_LOGIN_INVALID');
  return runtime.db.transaction().execute(async db => {
    await db.selectFrom('staff').select('id').where('id','=',account.staff_id).forUpdate().execute();
    const current = await db.selectFrom('employee_account').selectAll().where('staff_id','=',account.staff_id).executeTakeFirst();
    if (!current || current.version !== account.version || current.password_hash !== account.password_hash) throw new ApiFailure(401,'ACCOUNT_LOGIN_INVALID');
    return issueAccountSession(db,account.staff_id,requestId,'PASSWORD');
  });
}
export async function accountProfile(db: Kysely<Database>, target: string) {
  const staff = await db.selectFrom('staff').select(['id','name']).where('id','=',target).executeTakeFirstOrThrow();
  const account = await db.selectFrom('employee_account').selectAll().where('staff_id','=',target).executeTakeFirst();
  const roles = (await db.selectFrom('staff_role').select('role').where('staff_id','=',target).orderBy('role').execute()).map(r=>r.role);
  return { staffId: target, username: account?.username ?? null, name: staff.name, roles,
    profileCompleted: account?.profile_completed ?? true, mustChangePassword: account?.must_change_password ?? false, hasPassword: !!account };
}
async function audit(db: Kysely<Database>, actor: string, target: string, action: string, requestId: string) {
  await db.insertInto('audit_event').values({ actor_id: actor, action, entity_type: 'staff', entity_id: target, before_after: { changed: true }, request_id: requestId }).execute();
}
export async function createAccount(runtime: Runtime, request: FastifyRequest, input: { username: string; password: string; name: string; staffId?: string | undefined; roles: Role[] }) {
  requireAccounts(runtime);
  await accountBudget(runtime,'account-create:'+request.actor!.id);
  const target = input.staffId ?? randomUUID();
  const hashed = await hashUatPassword(input.password);
  return accountMutation(runtime,request,target,'account.create',input,true,async (db,actor) => {
    if (await db.selectFrom('employee_account').select('staff_id').where('username','=',input.username).executeTakeFirst()) throw new ApiFailure(409,'ACCOUNT_USERNAME_EXISTS');
    if (await db.selectFrom('employee_account').select('staff_id').where('staff_id','=',target).executeTakeFirst()) throw new ApiFailure(409,'ACCOUNT_ALREADY_EXISTS');
    if (input.staffId) {
      if (!await db.selectFrom('staff').select('id').where('id','=',target).executeTakeFirst()) throw new ApiFailure(404,'NOT_FOUND');
    } else await db.insertInto('staff').values({ id: target, name: input.name }).execute();
    await db.insertInto('employee_account').values({ staff_id: target, username: input.username, password_salt: hashed.salt, password_hash: hashed.hash }).execute();
    if (!input.staffId && input.roles.length) await db.insertInto('staff_role').values(input.roles.map(role=>({ staff_id: target, role }))).execute();
    await audit(db,actor,target,'account.created',request.id);
    return { status: 201, body: { ok: true } };
  });
}
export async function changeAccountName(runtime: Runtime, request: FastifyRequest, target: string, name: string, admin = false) {
  const key = accountNameKey(name);
  if (!key || key.length > 40) throw new ApiFailure(400,'VALIDATION_ERROR');
  return accountMutation(runtime,request,target,'account.name:'+target,{ name },admin,async (db,actor) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['hms.name',key])},0))`.execute(db);
    const existing = await db.selectFrom('employee_account').select('staff_id').where('display_key','=',key).executeTakeFirst();
    if (existing && existing.staff_id !== target) throw new ApiFailure(409,'NAME_ALREADY_EXISTS');
    const names = await db.selectFrom('staff').select(['id','name']).execute();
    if (names.some(s=>s.id !== target && accountNameKey(s.name) === key)) throw new ApiFailure(409,'NAME_ALREADY_EXISTS');
    if (!await db.selectFrom('employee_account').select('staff_id').where('staff_id','=',target).executeTakeFirst()) throw new ApiFailure(404,'NOT_FOUND');
    await db.updateTable('employee_account').set({ display_key: key, profile_completed: true, version: sql`version+1` }).where('staff_id','=',target).execute();
    await db.updateTable('staff').set({ name: name.normalize('NFKC').trim().replace(/(?:师兄)+$/u,'').trim()+'师兄' }).where('id','=',target).execute();
    await audit(db,actor,target,'account.name.changed',request.id);
    return { status: 200, body: { ok: true } };
  });
}
export async function changeAccountPassword(runtime: Runtime, request: FastifyRequest, target: string, newPassword: string, currentPassword?: string) {
  const admin = currentPassword === undefined;
  await accountBudget(runtime,'password-change:'+request.actor!.id);
  const hashed = await hashUatPassword(newPassword);
  return accountMutation(runtime,request,target,'account.password:'+target,{ newPassword, currentPassword: currentPassword ?? null },admin,async (db,actor) => {
    const account = await db.selectFrom('employee_account').selectAll().where('staff_id','=',target).executeTakeFirst();
    if (!account) throw new ApiFailure(404,'NOT_FOUND');
    if (currentPassword !== undefined) {
      if (!await verifyAccountPassword(currentPassword, account)) throw new ApiFailure(401, 'ACCOUNT_PASSWORD_INVALID');
      if (Buffer.from(newPassword).equals(Buffer.from(currentPassword))) throw new ApiFailure(400, 'ACCOUNT_PASSWORD_UNCHANGED');
    }
    await db.updateTable('employee_account').set({ password_salt: hashed.salt, password_hash: hashed.hash, must_change_password: admin, version: sql`version+1` }).where('staff_id','=',target).execute();
    await audit(db,actor,target,admin ? 'account.password.reset' : 'account.password.changed',request.id);
    return { status: 200, body: { ok: true } };
  });
}
export async function logoutAllAccounts(runtime: Runtime, request: FastifyRequest) {
  const target = request.actor!.id;
  return accountMutation(runtime,request,target,'account.logout-all',{},false,async (db,actor)=>{
    await revokeAccountSessions(db,target);
    await audit(db,actor,target,'account.sessions.revoked',request.id);
    return { status: 200, body: { ok: true } };
  });
}
