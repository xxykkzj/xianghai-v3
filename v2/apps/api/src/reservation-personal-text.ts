import { assertProtectedDraftText, ProtectedDraftTextError, type EncryptedIdentity, type ProtectedDraftPayload } from '@hms/domain/server';
import type { Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { requirePersonalData, type ReservationDatabase } from './reservation-common.js';
export function protectedDraftTextFailure(error: unknown): ApiFailure | undefined {
  return error instanceof ProtectedDraftTextError ? new ApiFailure(400, 'VALIDATION_ERROR', { fields: error.fields }) : undefined;
}
export function assertReservationDraftText(payload: ProtectedDraftPayload, knownNumbers: readonly string[] = []): void {
  try { assertProtectedDraftText(payload, knownNumbers); }
  catch (error) { throw protectedDraftTextFailure(error) ?? error; }
}
export function knownIdentityNumbers(runtime: Runtime, rows: readonly { person_id: string; doc_type: string; number_encrypted: unknown }[]): string[] {
  if (!rows.length) return [];
  const identity = requirePersonalData(runtime).identity;
  try { return rows.map(row => identity.decrypt(row.number_encrypted as EncryptedIdentity, { personId: row.person_id, documentType: row.doc_type })); }
  catch { throw new ApiFailure(503, 'PERSONAL_DATA_UNAVAILABLE'); }
}
export async function loadKnownPersonNumbers(db: ReservationDatabase, runtime: Runtime, personIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(personIds)];
  const rows = ids.length ? await db.selectFrom('person_identity').select(['person_id', 'doc_type', 'number_encrypted']).where('person_id', 'in', ids).execute() : [];
  return knownIdentityNumbers(runtime, rows);
}
export async function assertReservationPersonalText(db: ReservationDatabase, runtime: Runtime, payload: ProtectedDraftPayload, additionalPersonIds: readonly string[] = []): Promise<void> {
  const ids = [...additionalPersonIds, ...payload.members.flatMap(member => member.personId ? [member.personId] : [])];
  assertReservationDraftText(payload, await loadKnownPersonNumbers(db, runtime, ids));
}
