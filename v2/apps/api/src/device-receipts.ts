import type { FastifyRequest } from 'fastify';
import { DeviceOperationReceiptSchema, capabilitiesForRoles } from '@hms/contracts';
import { authenticate } from './authentication.js';
import { ApiFailure } from './errors.js';
import type { Runtime } from './runtime.js';
export async function deviceReceipt(runtime: Runtime, request: FastifyRequest, key: string) {
  if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
  const actorId = request.actor.id;
  return runtime.db.transaction().execute(async db => {
    await db.selectFrom('staff').select('id').where('id', '=', actorId).forShare().execute();
    const actor = await authenticate(db, request);
    if (!capabilitiesForRoles(actor.roles).includes('devices.manage')) throw new ApiFailure(403, 'FORBIDDEN');
    const row = await db.selectFrom('idempotency').select(['response', 'status_code']).where('actor_id', '=', actor.id).where('key', '=', key).where(eb => eb.or([eb('operation', '=', 'device.desk.created'), eb('operation', 'like', 'device.desk.updated:%'), eb('operation', 'like', 'device.revoked:%'), eb('operation', 'like', 'device.pairing.%')])).executeTakeFirst();
    return DeviceOperationReceiptSchema.parse(row ? { state: 'COMPLETED', status: row.status_code, body: row.response } : { state: 'NOT_FOUND' });
  });
}
