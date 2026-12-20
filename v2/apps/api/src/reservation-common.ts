import { safeReservationPersonalTextResponse } from './reservation-personal-response.js';
import { safeReservationPersonalView } from './reservation-personal-view.js';
import { safeReservationReasonResponse } from './reservation-reason-view.js';
import { withStayReasonContext } from './stay-reasons.js';
import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import pg from 'pg';
import { fromKysely } from 'pg-boss';
import type { Database, JsonValue } from '@hms/db';
import { capabilitiesForRoles, createApiError, roomCardClearanceIntent, RoomCardClearanceDetailsSchema, type Capability } from '@hms/contracts';
import type { EncryptedDraftPayload } from '@hms/domain/server';
import { redactSensitive } from '@hms/domain';
import type { FastifyRequest } from 'fastify';
import type { Runtime } from './runtime.js';
import { authenticate } from './authentication.js';
import { ApiFailure } from './errors.js';
import { requestHash } from './security.js';
import { idempotent, type Outcome } from './mutations.js';
import { asJson, type InventoryDatabase } from './inventory-common.js';
export type ReservationDatabase = InventoryDatabase;
export type ReservationTransaction = Transaction<Database>;
export type DateInterval = { from: string; to: string };
export function pgRange(during: DateInterval): string { return `[${during.from},${during.to})`; }
export function dateInterval(during: string): DateInterval {
  const match = /^\["?(\d{4}-\d{2}-\d{2})"?,"?(\d{4}-\d{2}-\d{2})"?\)$/.exec(during);
  if (!match) throw new Error('PERSISTED_DATE_RANGE_INVALID');
  return { from: match[1]!, to: match[2]! };
}
export function requirePersonalData(runtime: Runtime) {
  if (!runtime.personalData) throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE');
  return runtime.personalData;
}
export interface ReservationChange extends Outcome { entityType: string; entityId: string; audit: JsonValue; notify?: boolean; recordAudit?: boolean; auditEventId?:string; protectedReason?: { eventId:string; envelope:EncryptedDraftPayload } }
const abandonedCardOperation = 'reservation.card.abandoned';
function isAbandonedCardReceipt(body: JsonValue) {
  return body !== null && typeof body === 'object' && !Array.isArray(body) && body['code'] === 'OPERATION_ABANDONED';
}
function isCardRiskRefusal({ status, body }: Outcome) {
  return status === 409 && body !== null && typeof body === 'object'
    && !Array.isArray(body) && (body['code'] === 'CARD_RISK_CONFIRMATION_REQUIRED' || body['code'] === 'CARD_RISK_CONFIRMATION_STALE');
}
function isRoomCardClearanceRefusal({ status, body }: Outcome) {
  return status === 409 && body !== null && typeof body === 'object' && !Array.isArray(body)
    && body['code'] === 'CARD_RETURN_REQUIRED' && RoomCardClearanceDetailsSchema.safeParse(body['details']).success;
}
function concurrentReservationFailure(error: unknown): ApiFailure | undefined {
  return error instanceof pg.DatabaseError && (error.code === '40P01' || error.code === '40001')
    ? new ApiFailure(409, 'RESERVATION_CONCURRENT_WRITE') : undefined;
}
function reservationFailure(error: unknown): ApiFailure | undefined {
  if (error instanceof ApiFailure) return error;
  const concurrent = concurrentReservationFailure(error);
  if (concurrent) return concurrent;
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  if (error.code === '23P01') {
    const constraint = 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : '';
    return new ApiFailure(409, constraint.includes('person') ? 'PERSON_STAY_CONFLICT' : constraint.includes('gender') ? 'ALLOCATION_GENDER' : 'ALLOCATION_CONFLICT');
  }
  if (error.code === '23505') return new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  if (['23503', '23514', '22P02'].includes(String(error.code))) return new ApiFailure(409, 'RESERVATION_STATE_CONFLICT');
  return undefined;
}
async function safeSuccessfulResponse(db:ReservationTransaction,runtime:Runtime,actorId:string,body:JsonValue):Promise<JsonValue>{
  const textChecked=await safeReservationPersonalTextResponse(db,runtime,actorId,body);
  return safeReservationReasonResponse(await safeReservationPersonalView(db,runtime,textChecked));
}
/** Same current-authority lock as inventory, with one globally unique operation UUID per actor. */
export async function reservationWrite(runtime: Runtime, request: FastifyRequest, operation: string, input: unknown,
  perform: (db: ReservationTransaction, actorId: string) => Promise<ReservationChange>, capability: Capability = 'reservations.manage'): Promise<Outcome> {
  if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
  const actorId = request.actor.id; const key = request.headers['idempotency-key'];
  if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
  return runtime.db.transaction().execute(async (db) => {
    await db.selectFrom('staff').select('id').where('id', '=', actorId).forUpdate().execute();
    const actor = await authenticate(db, request);
    if (!capabilitiesForRoles(actor.roles).includes(capability)) throw new ApiFailure(403, 'FORBIDDEN');
    const previous = await db.selectFrom('idempotency').select(['operation','request_hash','response','status_code']).where('actor_id', '=', actorId).where('key', '=', key).where('operation', 'like', 'reservation.%').executeTakeFirst();
    const ledgerOperation = operation.startsWith('reservation.ledger.');
    if (previous && ((previous.operation === abandonedCardOperation && (operation.startsWith('reservation.card.') || ledgerOperation))
      || (ledgerOperation && previous.operation === operation && isAbandonedCardReceipt(previous.response)))) {
      return { status: previous.status_code, body: previous.response };
    }
    if (previous && previous.operation !== operation) throw new ApiFailure(409, 'IDEMPOTENCY_CONFLICT');
    if (operation.startsWith('reservation.draft.saved:')) requirePersonalData(runtime);
    const ledgerConfirmation = ledgerOperation && input && typeof input === 'object' && 'confirmCardRisk' in input;
    const roomClearance = /^reservation\.(?:stays\.checked_out|stay\.(?:moved|unused)):/.test(operation)
      ? roomCardClearanceIntent(input) : null;
    // 确认可以补交，房间、范围和其他业务字段仍由原指纹约束。
    const intent = ledgerConfirmation ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'confirmCardRisk'))
      : roomClearance?.intent ?? input;
    // Preserve a pre-key receipt only when its original fingerprint exactly matches this unchanged request.
    const protectFingerprint = (value: unknown) => runtime.personalData ? { digest: runtime.personalData.fingerprintRequest(requestHash(value)) } : value;
    const fingerprint = previous?.request_hash === requestHash(intent) ? intent : protectFingerprint(intent);
    const legacyFingerprint = previous && roomClearance?.confirmed ? protectFingerprint(input) : null;
    const matchesLegacy = legacyFingerprint !== null && previous?.request_hash === requestHash(legacyFingerprint);
    const outcome=await idempotent(db, actorId, operation, key, matchesLegacy ? legacyFingerprint : fingerprint, async () => {
      await sql`savepoint reservation_write`.execute(db);
      try {
        const result = await withStayReasonContext(db,actorId,runtime.personalData,input,()=>perform(db,actorId));
        // Check while the savepoint still exists, before audit/outbox or a new durable success receipt.
        const safeBody=result.status<400?await safeSuccessfulResponse(db,runtime,actorId,result.body):result.body;
        if (result.recordAudit !== false) {
          let audit=asJson(redactSensitive(result.audit));
          if(result.protectedReason){
            if(audit===null||typeof audit!=='object'||Array.isArray(audit))throw new Error('PROTECTED_REASON_METADATA_REQUIRED');
            // The service created this AEAD value for its reservation event and current actor; never redact ciphertext into an unrecoverable value.
            audit={...audit,reasonEventId:result.protectedReason.eventId,reasonProtected:asJson(result.protectedReason.envelope)};
          }
          await db.insertInto('audit_event').values({ ...(result.auditEventId?{id:result.auditEventId}:{}), actor_id: actorId, action: operation.split(':')[0]!, entity_type: result.entityType, entity_id: result.entityId,
            before_after:audit, request_id: request.id }).execute();
        }
        if (result.notify !== false) {
          const eventId = randomUUID();
          await db.insertInto('outbox').values({ id: eventId, topic: operation.split(':')[0]!, payload: { entityType: result.entityType, entityId: result.entityId, operationKey: key, text: '预订或住宿安排已更新，请刷新订单核对。' }, last_error: null, completed_at: null }).execute();
          if (!await runtime.boss.send(runtime.outboxQueue, { eventId }, { db: fromKysely(db) })) throw new Error('OUTBOX_ENQUEUE_FAILED');
        }
        await sql`set constraints all immediate`.execute(db);
        await sql`release savepoint reservation_write`.execute(db);
        return { status: result.status, body: safeBody };
      } catch (error) {
        const failure = reservationFailure(error); if (!failure || failure.status>=500) throw error;
        await sql`rollback to savepoint reservation_write`.execute(db);
        await sql`release savepoint reservation_write`.execute(db);
        return { status: failure.status, body: asJson(createApiError(failure.code, request.id, failure.details)) };
      }
    }, ledgerConfirmation ? isCardRiskRefusal : roomClearance?.confirmed ? isRoomCardClearanceRefusal : undefined);
    return outcome.status<400?{...outcome,body:await safeSuccessfulResponse(db,runtime,actorId,outcome.body)}:outcome;
  }).catch((error: unknown) => {
    // For a begun transaction, Kysely awaits full rollback before rethrowing a
    // definite PostgreSQL refusal. A refusal before BEGIN has made no writes.
    // Neither path preserves a new receipt. Transport/commit-unknown errors stay
    // unchanged, rather than claiming "not saved".
    const failure = concurrentReservationFailure(error);
    if (failure) throw failure;
    throw error;
  });
}
export async function operationReceipt(runtime: Runtime, request: FastifyRequest, key: string, abandonCard = false) {
  if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
  const actorId = request.actor.id;
  return runtime.db.transaction().execute(async (db) => {
    // Use the writer's lock when sealing so absence and insertion are one decision.
    const staff = db.selectFrom('staff').select('id').where('id', '=', actorId);
    await (abandonCard ? staff.forUpdate() : staff.forShare()).execute();
    const actor = await authenticate(db, request);
    if (!capabilitiesForRoles(actor.roles).includes('reservations.manage')) throw new ApiFailure(403, 'FORBIDDEN');
    const receipt = await db.selectFrom('idempotency').select(['operation', 'response', 'status_code']).where('actor_id', '=', actorId).where('key', '=', key).where('operation', 'like', 'reservation.%').executeTakeFirst();
    if (abandonCard && receipt?.operation.startsWith('reservation.ledger.')
      && isCardRiskRefusal({ status: receipt.status_code, body: receipt.response })) {
      // Seal the provisional receipt under the same actor lock as a late confirmation.
      const body = asJson(createApiError('OPERATION_ABANDONED', request.id));
      await db.updateTable('idempotency').set({ operation: abandonedCardOperation, status_code: 409, response: body })
        .where('actor_id', '=', actorId).where('operation', '=', receipt.operation).where('key', '=', key).execute();
      return { state: 'COMPLETED' as const, status: 409, body };
    }
    if (receipt) return { state: 'COMPLETED' as const, status: receipt.status_code, body: receipt.status_code<400?await safeSuccessfulResponse(db,runtime,actorId,receipt.response):receipt.response };
    if (!abandonCard) return { state: 'NOT_FOUND' as const };
    const outcome = await idempotent(db, actorId, abandonedCardOperation, key, {}, async () => ({
      status: 409, body: asJson(createApiError('OPERATION_ABANDONED', request.id)),
    }));
    return { state: 'COMPLETED' as const, ...outcome };
  });
}
