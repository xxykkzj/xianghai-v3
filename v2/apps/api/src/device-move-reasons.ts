import type { Kysely, Selectable, Transaction } from 'kysely';
import type { Database, DeviceMovePreparationTable, JsonValue } from '@hms/db';
import { DeviceMovePreparationResponseSchema, MoveStaySchema, type MoveStayInput } from '@hms/contracts';
import type { EncryptedDraftPayload } from '@hms/domain/server';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import type { PersonalDataServices } from './personal-data.js';
import { requireDevicePersonalData } from './device-reasons.js';
import { requestHash } from './security.js';

export const PROTECTED_MOVE_REASON = '换房理由已保护，按原方案办理。';
export function moveIntent(input: MoveStayInput) {
  const { cardRiskConfirmation: ignored, deviceCheckouts: ignored2, devicePreparationId: ignored3, ...intent } = input;
  void ignored; void ignored2; void ignored3; return intent;
}
export function safeDeviceMove(input: MoveStayInput): MoveStayInput {
  return { ...input, reason: PROTECTED_MOVE_REASON, ...(input.occurrence.kind === 'BACKFILL' ? { occurrence: { ...input.occurrence, reason: PROTECTED_MOVE_REASON } } : {}) };
}
export function safeDeviceMoveResponse(value: JsonValue): JsonValue {
  const parsed = DeviceMovePreparationResponseSchema.safeParse(value);
  return parsed.success ? asJson({ preparation: { ...parsed.data.preparation, move: safeDeviceMove(parsed.data.preparation.move) } }) : value;
}
async function originalMove(db: Kysely<Database>, prep: Selectable<DeviceMovePreparationTable>, services: PersonalDataServices | undefined) {
  const stored = MoveStaySchema.parse(prep.move);
  if (!prep.reason_event_id) {
    if (requestHash(moveIntent(stored)) !== prep.move_hash) throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE');
    return stored;
  }
  try {
    const personal = requireDevicePersonalData(services);
    const event = await db.selectFrom('audit_event').select(['id', 'actor_id', 'action', 'entity_id', 'before_after']).where('id', '=', prep.reason_event_id).executeTakeFirst();
    if (!event || event.actor_id !== prep.actor_id || event.action !== 'device-move.prepared' || event.entity_id !== prep.id) throw new Error('PROTECTED_MOVE_REFERENCE_INVALID');
    const metadata = event.before_after as { reasonProtected?: JsonValue };
    const restored = personal.auditReasons.decrypt(metadata.reasonProtected as unknown as EncryptedDraftPayload, { eventId: event.id, actorId: prep.actor_id }) as { reason?: unknown };
    if (typeof restored.reason !== 'string') throw new Error('PROTECTED_MOVE_REASON_INVALID');
    const move = MoveStaySchema.parse({ ...stored, reason: restored.reason });
    if (personal.fingerprintRequest(requestHash(moveIntent(move))) !== prep.move_hash) throw new Error('PROTECTED_MOVE_HASH_INVALID');
    return move;
  } catch { throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE'); }
}
export async function resolveDeviceMoveInput(db: Transaction<Database>, actorId: string, reservationId: string, stayId: string, input: MoveStayInput, services: PersonalDataServices | undefined): Promise<MoveStayInput> {
  if (!input.devicePreparationId) return input;
  const prep = await db.selectFrom('device_move_preparation').selectAll().where('id', '=', input.devicePreparationId).where('actor_id', '=', actorId).executeTakeFirst();
  if (!prep) throw new ApiFailure(404, 'NOT_FOUND');
  if (prep.reservation_id !== reservationId || prep.source_stay_id !== stayId) throw new ApiFailure(409, 'COMMAND_TARGET_CHANGED');
  const original = await originalMove(db, prep, services);
  if ((input.reason !== PROTECTED_MOVE_REASON && input.reason !== original.reason) || requestHash(moveIntent(safeDeviceMove(input))) !== requestHash(moveIntent(safeDeviceMove(original)))) throw new ApiFailure(409, 'COMMAND_TARGET_CHANGED');
  return { ...input, reason: original.reason };
}
