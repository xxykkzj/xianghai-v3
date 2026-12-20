import { randomUUID } from 'node:crypto';
import { redactSensitive } from '@hms/domain';
import type { Transaction } from 'kysely';
import type { Database, JsonValue } from '@hms/db';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import type { PersonalDataServices } from './personal-data.js';
import { requestHash } from './security.js';

export function requireDevicePersonalData(services: PersonalDataServices | undefined): PersonalDataServices {
  if (!services) throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE');
  return services;
}
/** The caller must insert this exact event ID and actor in the same transaction. */
export function protectDeviceReason(services: PersonalDataServices | undefined, actorId: string, reason: string, eventId: string = randomUUID()) {
  try {
    const reasonProtected = requireDevicePersonalData(services).auditReasons.encrypt({ reason }, { eventId, actorId });
    return { eventId, reference: `audit:${eventId}`, metadata: { reasonEventId: eventId, reasonProtected: asJson(reasonProtected) } };
  } catch { throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE'); }
}
export function protectedDeviceAudit(services: PersonalDataServices | undefined, actorId: string, eventId: string, value: JsonValue): JsonValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || typeof value['reason'] !== 'string') return asJson(redactSensitive(value));
  const { reason, ...metadata } = value;
  return { ...asJson(redactSensitive(metadata)) as Record<string, JsonValue>, ...protectDeviceReason(services, actorId, reason as string, eventId).metadata };
}
/** Fingerprint the original request, never the safe projection or a randomly encrypted replacement. */
export async function protectedDeviceRequest(db: Transaction<Database>, services: PersonalDataServices | undefined, actorId: string, operation: string, key: string, input: unknown) {
  const originalHash = requestHash(input);
  const previous = await db.selectFrom('idempotency').select('request_hash').where('actor_id', '=', actorId).where('operation', '=', operation).where('key', '=', key).executeTakeFirst();
  // Legacy receipts retain their historical hash; the normal idempotency comparison still applies.
  if (previous?.request_hash === originalHash) return input;
  return { digest: requireDevicePersonalData(services).fingerprintRequest(originalHash) };
}
