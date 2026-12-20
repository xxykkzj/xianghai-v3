// Imported only by the local development application.
import { createHmac, randomUUID } from 'node:crypto';
import { Body, Controller, Inject, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DingTalkFlowSchema, IdSchema } from '@hms/contracts';
import { createDingTalkIdentitySimulator } from '@hms/simulators';
import { syntheticStaff } from '@hms/uat-data';
import { PublicEndpoint } from './policy.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import type { DingTalkConfiguration } from './dingtalk-service.js';
export const DEVELOPMENT_DINGTALK = Symbol('development-dingtalk');
const schema = z.strictObject({ staffId: IdSchema, flow: DingTalkFlowSchema });
export function syntheticDingTalkConfiguration(key: string) {
 const simulator = createDingTalkIdentitySimulator();
 const config: DingTalkConfiguration = { scopeId: 'hms-synthetic-local-dingtalk', corpId: 'hms-synthetic-corp', clientId: 'hms-synthetic-client',
  environment: 'SYNTHETIC', fingerprintKey: createHmac('sha256', key).update('dingtalk-login-fingerprint').digest(), provider: simulator.provider };
 return { config, simulator, issued: new Set<string>() };
}
export type DevelopmentDingTalk = ReturnType<typeof syntheticDingTalkConfiguration>;
@Controller('api/dev/dingtalk')
export class DevelopmentDingTalkController {
 constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(DEVELOPMENT_DINGTALK) private readonly source: { value: DevelopmentDingTalk | null }) {}
 @Post('code') @PublicEndpoint(true)
 async code(@Body() body: unknown, @Req() request: FastifyRequest) {
  const parsed = schema.safeParse(body), key = IdSchema.safeParse(request.headers['idempotency-key']);
  if (!parsed.success || !key.success) throw new ApiFailure(400, 'VALIDATION_ERROR');
  const staff = syntheticStaff.find(s => s.id === parsed.data.staffId);
  if (!staff) throw new ApiFailure(400, 'VALIDATION_ERROR');
  const source = this.source.value; if (!source) throw new ApiFailure(503, 'DINGTALK_UNAVAILABLE');
  if (source.issued.has(key.data)) throw new ApiFailure(409, 'DINGTALK_REAUTHENTICATE');
  if (source.issued.size >= 10000) throw new ApiFailure(503, 'DINGTALK_UNAVAILABLE');
  source.issued.add(key.data);
  const userId = 'synthetic-staff-' + staff.id;
  await this.runtime.db.transaction().execute(async db => {
   const existingStaff = await db.selectFrom('staff').select('id').where('id', '=', staff.id).forUpdate().executeTakeFirst();
   if (!existingStaff) throw new ApiFailure(404, 'NOT_FOUND');
   await db.insertInto('dingtalk_identity').values({ id: randomUUID(), corp_id: source.config.corpId, user_id: userId, staff_id: staff.id })
    .onConflict(oc => oc.columns(['corp_id','user_id']).doNothing()).execute();
   const identity = await db.selectFrom('dingtalk_identity').select('staff_id').where('corp_id', '=', source.config.corpId).where('user_id', '=', userId).executeTakeFirstOrThrow();
   if (identity.staff_id !== staff.id) throw new ApiFailure(403, 'FORBIDDEN');
   await db.insertInto('audit_event').values({ actor_id: null, action: 'development.dingtalk.code.created', entity_type: 'staff', entity_id: staff.id,
    before_after: { synthetic: true, flow: parsed.data.flow }, request_id: request.id }).execute();
  });
  return source.simulator.issue(source.config.scopeId, parsed.data.flow, { corpId: source.config.corpId, userId, displayName: staff.name });
 }
}
