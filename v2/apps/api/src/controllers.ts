import { readOperationsHealth } from './operations-health.js';
import { readAuditHistory } from './audit-relations.js';
import { Controller, Get, Post, Put, Inject, Req, Res, Param, Body, HttpCode, Query } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { staffRoleMutationSchema, NotificationTopicSchema, type StaffSummary } from '@hms/contracts';
import { sql } from 'kysely';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access, PublicEndpoint, LogoutEndpoint } from './policy.js';
import { authenticate, CSRF_COOKIE, SESSION_COOKIE, sessionDto } from './authentication.js';
import { ApiFailure } from './errors.js';
import { idempotent, updateAccess } from './mutations.js';
@Controller('api')
export class FoundationController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  @Get('health/live') @PublicEndpoint()
  live() { return { status: 'ok' }; }
  @Get('health/ready') @PublicEndpoint()
  async ready() { await sql`select 1`.execute(this.runtime.db); return { status: 'ok' }; }
  @Get('session') @Access('session.read')
  session(@Req() request: FastifyRequest) { if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED'); return sessionDto(request.actor); }
  @Get('staff') @Access('staff.read')
  async staff() {
    const rows = await this.runtime.db.selectFrom('staff').leftJoin('staff_role', 'staff_role.staff_id', 'staff.id')
      .select(['staff.id', 'staff.name', 'staff.status', 'staff_role.role'])
      .orderBy('staff.created_at').orderBy('staff.id').orderBy('staff_role.role').execute();
    const staff: StaffSummary[] = [];
    for (const row of rows) {
      const previous = staff.at(-1);
      if (previous?.id === row.id) {
        if (row.role !== null) previous.roles.push(row.role);
      } else {
        staff.push({ id: row.id, name: row.name, enabled: row.status === 'ACTIVE', roles: row.role === null ? [] : [row.role] });
      }
    }
    return { staff };
  }
  @Put('staff/:id/access') @Access('staff.manage', true)
  async access(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) throw new ApiFailure(400, 'VALIDATION_ERROR');
    const parsed = staffRoleMutationSchema.safeParse(body);
    if (!parsed.success) throw new ApiFailure(400, 'VALIDATION_ERROR');
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
    const outcome = await updateAccess(this.runtime, request, id, parsed.data, key);
    return reply.status(outcome.status).send(outcome.body);
  }
  @Post('logout') @HttpCode(200) @LogoutEndpoint()
  async logout(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const key = request.headers['idempotency-key'];
    if (!request.actor || typeof key !== 'string') throw new ApiFailure(401, 'AUTH_REQUIRED');
    const initial = request.actor;
    const outcome = await this.runtime.db.transaction().execute(async (trx) => {
      await trx.selectFrom('staff').select('id').where('id', '=', initial.id).forUpdate().execute();
      const actor = await authenticate(trx, request, 'logout');
      return idempotent(trx, actor.id, `session.logout:${actor.sessionId}`, key, {}, async () => {
        const current = await trx.selectFrom('session').select('revoked_at').where('id', '=', actor.sessionId).executeTakeFirstOrThrow();
        if (current.revoked_at !== null) return { status: 200, body: { ok: true } };
        await trx.updateTable('session').set({ revoked_at: new Date() }).where('id', '=', actor.sessionId).execute();
        await trx.insertInto('audit_event').values({ actor_id: actor.id, action: 'session.logout', entity_type: 'session', entity_id: actor.sessionId, before_after: { ended: true }, request_id: request.id }).execute();
        return { status: 200, body: { ok: true } };
      });
    });
    reply.clearCookie(SESSION_COOKIE, { path: '/' }).clearCookie(CSRF_COOKIE, { path: '/' });
    return reply.status(outcome.status).send(outcome.body);
  }
  @Get('audit/:entityType/:id') @Access('audit.read')
  async audit(@Param('entityType') entityType: string, @Param('id') id: string, @Query('after') after?: string) {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
    const uuidEntities = ['legacy_import', 'retention_run', 'backup', 'staff', 'session', 'outbox', 'building', 'floor', 'room_type', 'room', 'room_closure', 'card_batch', 'inventory_import_batch', 'reservation', 'reservation_draft', 'approval_inbox', 'approval_mapping', 'approval_correction_draft', 'approval_backfill', 'approval_operation', 'report_export', 'person', 'personal_export', 'blacklist_entry', 'blacklist_import', 'task', 'room_stay', 'stay_settings', 'device', 'device_desk', 'device_command', 'device_move_preparation', 'device_pairing', 'room_checkout_intent', 'team_roster_import_batch', 'team_category'];
    const validEntity = uuidEntities.includes(entityType) ? uuid.test(id)
      : entityType === 'notification_settings' ? id === 'singleton'
      : entityType === 'notification_template' && NotificationTopicSchema.safeParse(id).success;
    if (!validEntity || (after !== undefined && !uuid.test(after))) throw new ApiFailure(400, 'VALIDATION_ERROR');
    return readAuditHistory(this.runtime.db, entityType, uuidEntities.includes(entityType) ? id.toLowerCase() : id, after?.toLowerCase());
  }
  @Get('operations/health') @Access('audit.read')
  async operations() {
    const counters = await this.runtime.db.selectFrom('outbox').select(['state', ({ fn }) => fn.countAll<string>().as('count')]).groupBy('state').execute();
    const failures=await this.runtime.db.selectFrom('stay_rule_failure').select(({fn})=>[fn.countAll<string>().as('count'),fn.max<Date>('last_seen_at').as('latest')]).where('resolved_at','is',null).executeTakeFirstOrThrow();
    return { operations: await readOperationsHealth(this.runtime.db), outbox: counters.map((counter) => ({ state: counter.state, count: Number(counter.count) })), stayRules:{unresolvedFailures:Number(failures.count),latestFailureAt:failures.latest?.toISOString()??null} };
  }
}
