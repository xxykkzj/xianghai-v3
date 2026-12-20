import { DevelopmentDingTalkController, DEVELOPMENT_DINGTALK, syntheticDingTalkConfiguration } from './dev-dingtalk.js';
// Imported only by the local development entry and integration harness.
import 'reflect-metadata';
import { createHmac, randomUUID } from 'node:crypto';
import { Controller, Get, Post, Inject, Body, Req, Res } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { syntheticStaff } from '@hms/uat-data';
import { createApplication, type ApplicationOptions } from './application.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { PublicEndpoint } from './policy.js';
import { ApiFailure } from './errors.js';
import { idempotent, staffSummary } from './mutations.js';
import { CSRF_COOKIE, SESSION_COOKIE, sessionDto } from './authentication.js';
import { digest } from './security.js';
const DEVELOPMENT_KEY = Symbol('development-session-key');
@Controller('api/dev')
class DevelopmentController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(DEVELOPMENT_KEY) private readonly key: string) {}
  @Get('identities') @PublicEndpoint()
  identities() { return { identities: syntheticStaff.map(({ id, name }) => ({ id, name })) }; }
  @Post('login') @PublicEndpoint(true)
  async login(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    if (typeof body !== 'object' || body === null || !('staffId' in body) || typeof body.staffId !== 'string' || Object.keys(body).length !== 1 || !syntheticStaff.some((staff) => staff.id === body.staffId)) throw new ApiFailure(400, 'VALIDATION_ERROR');
    const staffId = body.staffId;
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
    const derive = (scope: string) => createHmac('sha256', this.key).update(JSON.stringify([scope, staffId, key])).digest('hex');
    const token = derive('session');
    const csrf = derive('csrf');
    const outcome = await this.runtime.db.transaction().execute(async (trx) => {
      await trx.selectFrom('staff').select('id').where('id', '=', staffId).forUpdate().execute();
      const staff = await staffSummary(trx, staffId);
      if (!staff?.enabled) throw new ApiFailure(403, 'STAFF_DISABLED');
      const result = await idempotent(trx, staffId, 'development.login', key, { staffId }, async () => {
        const sessionId = randomUUID();
        await trx.insertInto('session').values({ id: sessionId, staff_id: staffId, token_hash: digest(token), csrf_hash: digest(csrf), expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000) }).execute();
        await trx.insertInto('audit_event').values({ actor_id: staffId, action: 'session.login', entity_type: 'session', entity_id: sessionId, before_after: { source: 'local-synthetic' }, request_id: request.id }).execute();
        return { status: 201, body: { ...sessionDto({ id: staffId, name: staff.name, roles: staff.roles, sessionId, csrf }) } };
      });
      const persisted = await trx.selectFrom('session').select(['id', 'expires_at', 'revoked_at']).where('token_hash', '=', digest(token)).executeTakeFirst();
      if (!persisted || persisted.revoked_at !== null || persisted.expires_at <= new Date()) throw new ApiFailure(401, 'SESSION_EXPIRED');
      return result;
    });
    const cookieOptions = { httpOnly: true, secure: false, sameSite: 'strict' as const, path: '/', maxAge: 8 * 60 * 60 };
    reply.setCookie(SESSION_COOKIE, token, cookieOptions).setCookie(CSRF_COOKIE, csrf, cookieOptions);
    return reply.status(outcome.status).send(outcome.body);
  }
}
export interface DevelopmentOptions extends ApplicationOptions { developmentKey: string }
export async function createDevelopmentApplication(options: DevelopmentOptions) {
  const origin = new URL(options.origin);
  if (process.env['NODE_ENV'] === 'production' || origin.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(origin.hostname) || options.developmentKey.length < 32) throw new Error('DEVELOPMENT_LOCAL_ONLY');
  const synthetic = options.dingtalk ? null : syntheticDingTalkConfiguration(options.developmentKey);
  return createApplication({ ...options, dingtalk: options.dingtalk ?? synthetic?.config, controllers: [DevelopmentController, DevelopmentDingTalkController, ...(options.controllers ?? [])], providers: [{ provide: DEVELOPMENT_DINGTALK, useValue: { value: synthetic } }, { provide: DEVELOPMENT_KEY, useValue: options.developmentKey }, ...(options.providers ?? [])] });
}
