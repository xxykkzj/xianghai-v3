import { lockBlacklistCatalog } from './blacklist-lock.js';
import { assertReservationPersonalText, protectedDraftTextFailure } from './reservation-personal-text.js';
import type { z } from 'zod';
import { DraftResponseSchema, type SaveReservationDraftSchema } from '@hms/contracts';
import { IdentityValidationError } from '@hms/domain';
import { resolveProtectedDraft, toProtectedDraftView, ProtectedDraftPayloadSchema, DraftDocumentError, type ProtectedDraftPayload } from '@hms/domain/server';
import type { EncryptedIdentity, EncryptedDraftPayload } from '@hms/domain/server';
import type { Selectable } from 'kysely';
import type { ReservationDraftTable } from '@hms/db';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
import { requirePersonalData, type ReservationChange, type ReservationDatabase, type ReservationTransaction } from './reservation-common.js';
export function decryptDraft(runtime: Runtime, row: Selectable<ReservationDraftTable>): ProtectedDraftPayload {
  if (row.retired_at) throw new ApiFailure(410, 'RETAINED_DATA_EXPIRED');
  const protectedData = requirePersonalData(runtime);
  // Encryption authenticates both identifiers, so rows cannot be exchanged between staff/drafts.
  return ProtectedDraftPayloadSchema.parse(protectedData.drafts.decrypt(row.payload_encrypted as unknown as EncryptedDraftPayload, { draftId: row.id, actorId: row.actor_id }));
}
export function draftResponse(runtime: Runtime, row: Selectable<ReservationDraftTable>) {
  try { return DraftResponseSchema.parse({ draft: { id: row.id, version: row.version, reservationId: row.reservation_id, reservationVersion: row.reservation_version, payload: toProtectedDraftView(decryptDraft(runtime, row)) } }); } catch (error) { throw protectedDraftTextFailure(error) ?? error; }
}
export async function ownDraft(db: ReservationDatabase, runtime: Runtime, id: string, actorId: string): Promise<z.infer<typeof DraftResponseSchema>> {
  if (!db.isTransaction) return db.transaction().setIsolationLevel('repeatable read').execute(tx => ownDraft(tx, runtime, id, actorId));
  const row = await db.selectFrom('reservation_draft').selectAll().where('id', '=', id).where('actor_id', '=', actorId).executeTakeFirst();
  if (!row) throw new ApiFailure(404, 'NOT_FOUND');
  await assertReservationPersonalText(db, runtime, decryptDraft(runtime, row));
  return draftResponse(runtime, row);
}
export async function saveDraft(db: ReservationTransaction, runtime: Runtime, id: string, actorId: string, input: z.infer<typeof SaveReservationDraftSchema>): Promise<ReservationChange> {
  const protectedData = requirePersonalData(runtime);
  await lockBlacklistCatalog(db, 'share');
  const old = await db.selectFrom('reservation_draft').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (old && old.actor_id !== actorId) throw new ApiFailure(404, 'NOT_FOUND');
  if (old?.retired_at) throw new ApiFailure(410, 'RETAINED_DATA_EXPIRED');
  requireVersion(old?.version ?? 0, input.expectedVersion);
  const previous = old ? decryptDraft(runtime, old) : undefined;
  let payload: ProtectedDraftPayload;
  try { payload = resolveProtectedDraft(input.payload, previous); }
  catch (error) { if (error instanceof IdentityValidationError) throw new ApiFailure(400, 'IDENTITY_INVALID'); if (error instanceof DraftDocumentError) throw new ApiFailure(400, error.code === 'IDENTITY_INVALID' ? 'IDENTITY_INVALID' : 'VALIDATION_ERROR', { fields: [{ field: error.field, message: error.message }], memberId: error.memberId, rowNumber: error.rowNumber }); throw protectedDraftTextFailure(error) ?? error; }
  await assertReservationPersonalText(db, runtime, payload, previous?.members.flatMap(member => member.personId ? [member.personId] : []) ?? []);
  const envelope = asJson(protectedData.drafts.encrypt(payload, { draftId: id, actorId }));
  const row = old ? await db.updateTable('reservation_draft').set({ payload_encrypted: envelope, version: old.version + 1, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow()
    : await db.insertInto('reservation_draft').values({ id, actor_id: actorId, payload_encrypted: envelope }).returningAll().executeTakeFirstOrThrow();
  return { status: 200, body: asJson(draftResponse(runtime, row)), entityType: 'reservation_draft', entityId: id, audit: { version: row.version, memberCount: payload.members.length }, notify: false };
}
export function decryptPersonDocument(runtime: Runtime, row: { person_id: string; doc_type: string; number_encrypted: unknown }) {
  return requirePersonalData(runtime).identity.decrypt(row.number_encrypted as EncryptedIdentity, { personId: row.person_id, documentType: row.doc_type });
}
