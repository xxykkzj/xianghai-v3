import type { FastifyRequest } from 'fastify';
import { capabilitiesForRoles, type Role, type SessionDto } from '@hms/contracts';
import type { Database } from '@hms/db';
import { sql, type Kysely } from 'kysely';
import { redactSensitiveText } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { digest, equalDigest } from './security.js';
export const SESSION_COOKIE = 'hms_session';
export const CSRF_COOKIE = 'hms_csrf';
export interface Actor { id: string; sessionId: string; name: string; roles: Role[]; csrf: string }
declare module 'fastify' { interface FastifyRequest { actor?: Actor; auditPrincipal?: string; accountSetup?: SessionDto['accountSetup'] } }
export async function authenticate(db: Kysely<Database>, request: FastifyRequest, mode: 'active' | 'logout' = 'active'): Promise<Actor> {
  const token = request.cookies[SESSION_COOKIE];
  const csrf = request.cookies[CSRF_COOKIE];
  if (!token || !csrf || token.length > 256 || csrf.length > 256) throw new ApiFailure(401, 'AUTH_REQUIRED');
  const session = await db.selectFrom('session').innerJoin('staff', 'staff.id', 'session.staff_id')
    .select(['session.id as sessionId', 'staff.id', 'staff.name', 'staff.status', 'session.csrf_hash', 'session.expires_at', 'session.revoked_at', sql<Date>`clock_timestamp()`.as('databaseNow')])
    .where('session.token_hash', '=', digest(token)).executeTakeFirst();
  if (!session || !equalDigest(csrf, session.csrf_hash)) throw new ApiFailure(401, 'SESSION_EXPIRED');
  request.auditPrincipal = session.id;
  if (mode === 'active' && session.status !== 'ACTIVE') throw new ApiFailure(403, 'STAFF_DISABLED');
  if (mode === 'active' && (session.revoked_at !== null || session.expires_at <= session.databaseNow)) throw new ApiFailure(401, 'SESSION_EXPIRED');
  const roles = await db.selectFrom('staff_role').select('role').where('staff_id', '=', session.id).orderBy('role').execute();
  return { id: session.id, sessionId: session.sessionId, name: session.name, roles: roles.map((r) => r.role), csrf };
}
export function sessionDto(actor: Actor): Omit<SessionDto, 'accountSetup'> {
  return { staff: { id: actor.id, name: redactSensitiveText(actor.name), status: 'ACTIVE' }, roles: actor.roles, capabilities: capabilitiesForRoles(actor.roles), csrfToken: actor.csrf };
}
