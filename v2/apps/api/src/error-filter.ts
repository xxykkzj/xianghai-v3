import { Catch, type ExceptionFilter, type ArgumentsHost, HttpException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createApiError } from '@hms/contracts';
import { authenticate } from './authentication.js';
import { miniSessionRecord } from './mini-authentication.js';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  constructor(private readonly runtime: Runtime) {}
  async catch(error: unknown, host: ArgumentsHost) {
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const transportStatus = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : undefined;
    const failure = error instanceof ApiFailure ? error : error instanceof HttpException && error.getStatus() < 500
      ? new ApiFailure(error.getStatus(), error.getStatus() === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR') : transportStatus !== undefined && transportStatus >= 400 && transportStatus < 500 ? new ApiFailure(transportStatus, 'VALIDATION_ERROR') : new ApiFailure(500, 'INTERNAL_ERROR');
    this.runtime.log({ level: failure.status >= 500 ? 'error' : 'warn', code: failure.code, requestId: request.id });
    if ([401, 403].includes(failure.status)) {
      try {
        // Prove a known identity even when an earlier origin check denied the request; this never grants access.
        if (!request.auditPrincipal) {
          if (request.headers.authorization?.startsWith('Bearer ')) {
            try { await miniSessionRecord(this.runtime.db, request, true); } catch { /* Still check an independently valid Web credential. */ }
          }
          if (!request.auditPrincipal) {
            try { await authenticate(this.runtime.db, request, 'logout'); } catch { /* Unknown credentials share the bounded anonymous budget. */ }
          }
        }
        const principal = request.auditPrincipal ?? request.actor?.id ?? request.miniActor?.id ?? null;
        const decision = principal === null ? this.runtime.anonymousAudit.record(failure.status as 401 | 403) : { write: true, summary: null };
        if (decision.write) await this.runtime.db.insertInto('audit_event').values({ actor_id: principal, action: 'access.denied', entity_type: 'route',
          entity_id: request.routeOptions.url ?? 'unmatched', before_after: { code: failure.code }, request_id: request.id }).execute();
        if (decision.summary) await this.runtime.db.insertInto('audit_event').values({ actor_id: null, action: 'access.denied.suppressed', entity_type: 'anonymous_audit',
          entity_id: 'process', before_after: { ...decision.summary }, request_id: request.id }).execute();
      } catch { this.runtime.log({ level: 'error', code: 'AUDIT_WRITE_FAILED', requestId: request.id }); }
    }
    return reply.status(failure.status).send(createApiError(failure.code, request.id, failure.details));
  }
}
