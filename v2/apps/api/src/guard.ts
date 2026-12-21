import { authenticateDevice } from './device-control.js';
import { authenticateMini, miniSessionRecord } from './mini-authentication.js';
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { capabilitiesForRoles } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { authenticate } from './authentication.js';
import { POLICY, type Policy } from './policy.js';
import { ApiFailure } from './errors.js';
import { validIdempotencyKey } from './security.js';
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policy: Policy | undefined = Reflect.getMetadata(POLICY, context.getHandler());
    if (!policy) throw new ApiFailure(403, 'FORBIDDEN');
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if ('audience' in policy) {
      if (policy.write && (typeof request.headers['idempotency-key'] !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(request.headers['idempotency-key']))) throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
      if (policy.audience === 'DEVICE_PAIR') return true;
      if (policy.audience === 'DEVICE') { await authenticateDevice(this.runtime.db, request.headers.authorization); return true; }
      if (policy.audience === 'MINI_PUBLIC') return true;
      if (policy.audience === 'MINI_CREDENTIAL') { await miniSessionRecord(this.runtime.db, request, policy.allowRevoked); return true; }
      const actor = await authenticateMini(this.runtime.db, request);
      request.miniActor = actor;
      if (!actor.capabilities.some(capability => capability === policy.capability)) throw new ApiFailure(403, 'FORBIDDEN');
      return true;
    }
    if (policy.write) {
      if (request.headers.origin !== this.runtime.origin) throw new ApiFailure(403, 'CSRF_INVALID');
      if (!validIdempotencyKey(request.headers['idempotency-key'])) throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
    }
    if ('public' in policy) return true;
    const actor = await authenticate(this.runtime.db, request, 'logout' in policy && policy.logout ? 'logout' : 'active');
    request.actor = actor;
    const account = await this.runtime.db.selectFrom('employee_account').select(['must_change_password', 'profile_completed']).where('staff_id','=',actor.id).executeTakeFirst();
    if (account) request.accountSetup = { profileCompleted: account.profile_completed, mustChangePassword: account.must_change_password };
    const passwordSetupRoutes = ['/api/session','/api/logout','/api/account','/api/account/name','/api/account/password','/api/account/sessions','/api/account/logout-all'];
    if (account?.must_change_password && !passwordSetupRoutes.includes(request.routeOptions.url ?? '')) throw new ApiFailure(403,'ACCOUNT_PASSWORD_REQUIRED');
    if (!capabilitiesForRoles(actor.roles).includes(policy.capability)) throw new ApiFailure(403, 'FORBIDDEN');
    if (policy.write && request.headers['x-csrf-token'] !== actor.csrf) throw new ApiFailure(403, 'CSRF_INVALID');
    return true;
  }
}
