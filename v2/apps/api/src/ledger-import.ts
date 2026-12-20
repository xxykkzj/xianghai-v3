import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { LedgerImportPreviewSchema, type LedgerImportCommit, type LedgerImportPreview } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { decodeBoundedBase64Upload, parseLedgerWorkbook, PROTECTED_DRAFT_MAX_BYTES, type EncryptedDraftPayload } from '@hms/domain/server';
import { ApiFailure } from './errors.js';
import { asJson } from './inventory-common.js';
import { requirePersonalData, type ReservationDatabase, type ReservationTransaction } from './reservation-common.js';
import { lockReservationRooms } from './reservation-locks.js';
import type { Runtime } from './runtime.js';

type ImportRow = LedgerImportPreview['rows'][number];
type ImportData = NonNullable<ImportRow['data']>;
type Candidate = ImportRow['rooms'][number]['candidates'][number];

const issueInstant = (date: string) => new Date(`${date}T00:00:00+08:00`);

function rowKey(data: Pick<ImportData, 'issuedOn' | 'cardCount' | 'purpose' | 'teamName' | 'recipientName' | 'remarks' | 'needsReview'>) {
  return [data.issuedOn, data.cardCount, data.purpose, data.teamName, data.recipientName,
    data.remarks.trim().replace(/\s+/gu, ' '), data.needsReview] as const;
}

function similarKeys(key: ReturnType<typeof rowKey>) {
  return key.map((_, omitted) => JSON.stringify(key.map((value, index) => index === omitted ? null : value)));
}

async function importedRowKeys(db: ReservationDatabase, rows: ImportData[], includeSimilar = false) {
  if (!rows.length) return [];
  const dates = [...new Set(rows.map(row => row.issuedOn))].map(issueInstant);
  const recipients = [...new Set(rows.map(row => row.recipientName))];
  // 只改一项时，制卡日期和领卡人至少有一项相同。
  const imported = await db.selectFrom('card_batch')
    .select(['issued_at', 'card_count', 'purpose', 'team_name', 'recipient_name', 'remarks', 'needs_review'])
    .where('source', '=', 'IMPORT')
    .where(eb => includeSimilar
      ? eb.or([eb('issued_at', 'in', dates), eb('recipient_name', 'in', recipients)])
      : eb('issued_at', 'in', dates))
    .execute();
  return imported.map(batch => rowKey({
    issuedOn: businessDateAt(batch.issued_at), cardCount: batch.card_count, purpose: batch.purpose,
    teamName: batch.team_name, recipientName: batch.recipient_name, remarks: batch.remarks,
    // 收卡会改变已收张数，待核对仍保留导入时的空状态。
    needsReview: batch.needs_review,
  }));
}

function matchRow(data: ImportRow['data'], exact: Set<string>, similar: Set<string>): ImportRow['match'] {
  if (!data) return 'none';
  const key = rowKey(data);
  if (exact.has(JSON.stringify(key))) return 'duplicate';
  return similarKeys(key).some(signature => similar.has(signature)) ? 'similar' : 'none';
}

function catalogRooms(db: ReservationDatabase) {
  return db.selectFrom('room as r').innerJoin('building as b', 'b.id', 'r.building_id')
    .innerJoin('floor as f', 'f.id', 'r.floor_id')
    .select(['r.id as roomId', 'r.number as roomNumber', 'b.name as buildingName'])
    .where('r.kind', '=', 'GUEST').where('r.archived_at', 'is', null)
    .where('b.archived_at', 'is', null).where('f.archived_at', 'is', null);
}

function invalidFile(message: string) {
  return new ApiFailure(400, 'IMPORT_INVALID', { errors: [{ rowNumber: 0, column: '文件', code: 'WORKBOOK_INVALID', message }] });
}

export async function createLedgerPreview(db: ReservationTransaction, runtime: Runtime, actor: string,
  upload: { filename: string; contentBase64: string }) {
  if (!/\.xlsx$/iu.test(upload.filename)) throw invalidFile('请选择 Excel .xlsx 文件。');
  let bytes: Uint8Array;
  try { bytes = decodeBoundedBase64Upload(upload.contentBase64); }
  catch { throw invalidFile('请选择不超过 2 MB 的有效 Excel .xlsx 文件。'); }
  const { rows, errors } = await parseLedgerWorkbook(bytes);
  const imported = await importedRowKeys(db, rows.flatMap(row => row.data ? [row.data] : []), true);
  const exact = new Set(imported.map(key => JSON.stringify(key)));
  const similar = new Set(imported.flatMap(similarKeys));
  const numbers = [...new Set(rows.flatMap(row => row.rooms.filter(room => room.strike === 'none').map(room => room.roomNumber)))];
  const candidates = numbers.length ? await catalogRooms(db)
    .where(sql<boolean>`r.number = any(${numbers}::text[])`).orderBy('b.name').orderBy('r.id').execute() : [];
  const byNumber = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const matches = byNumber.get(candidate.roomNumber) ?? [];
    matches.push(candidate);
    byNumber.set(candidate.roomNumber, matches);
  }
  const previewId = randomUUID();
  const preview = LedgerImportPreviewSchema.parse({
    previewId, errors, rows: rows.map(row => ({
      ...row, match: matchRow(row.data, exact, similar), rooms: row.rooms.map(({ strike, ...room }) => {
        const matches = strike === 'none' ? byNumber.get(room.roomNumber) ?? [] : [];
        return { ...room, candidates: matches, state: strike === 'full' ? 'withdrawn' : matches.length ? 'candidate' : 'unrecognized' };
      }),
    })),
  });
  if (Buffer.byteLength(JSON.stringify(preview)) > PROTECTED_DRAFT_MAX_BYTES) throw invalidFile('预览内容超过上限，请拆分为较小的文件。');
  const now = new Date();
  const fileHash = createHash('sha256').update(bytes).digest('hex');
  const payload = requirePersonalData(runtime).ledgerImports.encrypt(preview, { identifiers: [previewId, actor] });
  await db.deleteFrom('card_ledger_import_preview').where('expires_at', '<=', now).execute();
  await db.insertInto('card_ledger_import_preview').values({
    id: previewId, actor_id: actor, file_hash: fileHash, payload_encrypted: asJson(payload),
    expires_at: new Date(now.getTime() + 30 * 60 * 1000),
  }).execute();
  return { status: 200, body: { previewId }, entityType: 'card_ledger_import_preview', entityId: previewId,
    audit: { rowCount: rows.length, errorCount: errors.length }, notify: false };
}

export async function readLedgerPreview(db: ReservationDatabase, runtime: Runtime, actor: string, id: string) {
  const row = await db.selectFrom('card_ledger_import_preview').select(['expires_at', 'payload_encrypted'])
    .where('id', '=', id).where('actor_id', '=', actor).executeTakeFirst();
  if (!row) throw new ApiFailure(404, 'NOT_FOUND');
  if (row.expires_at.getTime() <= Date.now()) throw new ApiFailure(409, 'IMPORT_EXPIRED');
  const payload = requirePersonalData(runtime).ledgerImports.decrypt(row.payload_encrypted as unknown as EncryptedDraftPayload,
    { identifiers: [id, actor] });
  return { preview: LedgerImportPreviewSchema.parse(payload) };
}

function rowFailure(rowNumber: number, column: string, message: string) {
  return new ApiFailure(400, 'IMPORT_INVALID', { errors: [{ rowNumber, column, code: 'FIELD_INVALID', message }] });
}

export async function commitLedgerImport(db: ReservationTransaction, runtime: Runtime, actor: string, id: string,
  input: LedgerImportCommit, requestId: string) {
  const { preview } = await readLedgerPreview(db, runtime, actor, id);
  const rowsByNumber = new Map(preview.rows.map(row => [row.rowNumber, row]));
  const selected = input.rows.map(({ rowNumber, roomIds }) => {
    const row = rowsByNumber.get(rowNumber);
    if (!row?.data) throw rowFailure(rowNumber, '行', '这一行无法导入，请跳过或修正后重新预览。');
    return { row, data: row.data, roomIds, key: JSON.stringify(rowKey(row.data)) };
  });
  // 已有批次可能仍存着旧文件指纹，提交时按原行内容一并核对。
  const existing = new Set((await importedRowKeys(db, selected.map(entry => entry.data))).map(key => JSON.stringify(key)));
  const pending = selected.filter(entry => !existing.has(entry.key)).map(({ row, data, roomIds, key }) => {
    const offered = new Map(row.rooms.flatMap(room => room.candidates).map(room => [room.roomId, room]));
    const rooms = roomIds.map(roomId => {
      const room = offered.get(roomId);
      if (!room) throw rowFailure(row.rowNumber, '备注', '请选择本行预览中的房间。');
      return room;
    });
    if (new Set(rooms.map(room => room.roomNumber)).size !== rooms.length) {
      throw rowFailure(row.rowNumber, '备注', '同一房号只可选择一栋楼的房间。');
    }
    return { row, data, rooms, fingerprint: createHash('sha256').update(key).digest('hex') };
  });
  // 重叠工作簿按同样顺序占用唯一索引，避免交叉等待。
  pending.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint) || a.row.rowNumber - b.row.rowNumber);
  const roomIds = [...new Set(pending.flatMap(entry => entry.rooms.map(room => room.roomId)))];
  await lockReservationRooms(db, roomIds);
  const current = new Map((roomIds.length ? await catalogRooms(db).where('r.id', 'in', roomIds).execute() : [])
    .map(room => [room.roomId, room]));
  for (const { row, rooms } of pending) {
    if (rooms.some(room => current.get(room.roomId)?.roomNumber !== room.roomNumber
      || current.get(room.roomId)?.buildingName !== room.buildingName)) {
      throw new ApiFailure(409, 'IMPORT_STALE', { errors: [{ rowNumber: row.rowNumber, column: '备注',
        code: 'IMPORT_STALE', message: '房间资料已更新，请重新预览。' }] });
    }
  }

  let imported = 0;
  for (const { row, data, rooms, fingerprint } of pending) {
    const batchId = randomUUID();
    const withdrawn = row.rooms.filter(room => room.state === 'withdrawn').map(room => room.text);
    const saved = await db.insertInto('card_batch').values({
      id: batchId, source: 'IMPORT', import_fingerprint: fingerprint,
      recipient_name: data.recipientName, headcount: null, card_count: data.cardCount,
      team_name: data.teamName, purpose: data.purpose, expires_on: data.expiresOn, remarks: data.remarks,
      issued_by: actor, issued_at: issueInstant(data.issuedOn), imported_issuer_name: data.issuerName,
      returned_count: data.returnedCount, marked_disabled_in_lock: data.returnedCount === data.cardCount, needs_review: data.needsReview,
      imported_withdrawn_rooms: withdrawn,
    }).onConflict(conflict => conflict.column('import_fingerprint').doNothing()).returning('id').executeTakeFirst();
    if (!saved) continue;
    if (rooms.length) await db.insertInto('card_batch_room').values(rooms.map(room => ({
      id: randomUUID(), batch_id: batchId, room_id: room.roomId, stay_id: null,
    }))).execute();
    await db.insertInto('audit_event').values({
      actor_id: actor, action: 'reservation.ledger.imported', entity_type: 'card_batch', entity_id: batchId, request_id: requestId,
      before_after: { before: {}, after: { previewId: id, rowNumber: row.rowNumber, source: 'IMPORT', cardCount: data.cardCount,
        returnedCount: data.returnedCount, needsReview: data.needsReview, roomIds: rooms.map(room => room.roomId), withdrawnCount: withdrawn.length } },
    }).execute();
    imported++;
  }
  const result = { imported, duplicates: selected.length - imported, skipped: preview.rows.length - selected.length };
  return { status: 200, body: result, entityType: 'card_ledger_import_preview', entityId: id,
    audit: result, notify: false };
}
