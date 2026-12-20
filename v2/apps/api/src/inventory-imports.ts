import { randomUUID, createHash } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { CreateRoomSchema, InventoryImportRowSchema, ImportPreviewResponseSchema, ImportCommitResponseSchema, type ImportRowError } from '@hms/contracts';
import { redactSensitive } from '@hms/domain';
import { decodeBoundedBase64Upload, parseInventoryWorkbook } from '@hms/domain/server';
import type { Database, JsonValue } from '@hms/db';
import { ApiFailure } from './errors.js';
import { asJson, type InventoryChange } from './inventory-common.js';
import { lockCatalog, saveRoom } from './inventory-catalog.js';
import type { InventoryFactsSource } from './inventory-facts.js';
const ResolvedRowSchema = InventoryImportRowSchema.extend({ buildingId: z.uuid(), floorId: z.uuid(), roomTypeId: z.uuid().nullable() });
const SnapshotSchema = z.strictObject({ table: z.enum(['building', 'floor', 'room_type']), id: z.uuid(), version: z.number().int().positive() });
type Snapshot = z.infer<typeof SnapshotSchema>;
export async function previewImport(db: Transaction<Database>, actor: string, upload: { filename: string; contentBase64: string }): Promise<InventoryChange> {
  if (!/\.xlsx$/iu.test(upload.filename)) throw new ApiFailure(400, 'IMPORT_INVALID', { errors: [{ rowNumber: 0, column: '文件', code: 'XLSX_REQUIRED', message: '请选择 Excel .xlsx 文件。' }] });
  let bytes: Uint8Array;
  let parsed: Awaited<ReturnType<typeof parseInventoryWorkbook>>;
  try { bytes = decodeBoundedBase64Upload(upload.contentBase64); parsed = await parseInventoryWorkbook(bytes); }
  catch { throw new ApiFailure(400, 'IMPORT_INVALID', { errors: [{ rowNumber: 0, column: '文件', code: 'WORKBOOK_INVALID', message: '文件超出限制或不是可解析的安全 Excel 工作簿，请下载模板后重新填写。' }] }); }
  const errors: ImportRowError[] = [...parsed.errors];
  const normalized: z.infer<typeof ResolvedRowSchema>[] = []; const snapshots = new Map<string, Snapshot>(); const seen = new Set<string>();
  const [buildings, floors, types, rooms] = await Promise.all([
    db.selectFrom('building').selectAll().where('archived_at', 'is', null).execute(), db.selectFrom('floor').selectAll().where('archived_at', 'is', null).execute(),
    db.selectFrom('room_type').selectAll().where('archived_at', 'is', null).execute(), db.selectFrom('room').select(['building_id', 'number']).where('archived_at', 'is', null).execute(),
  ]);
  if (parsed.rows.length === 0 && errors.length === 0) errors.push({ rowNumber: 0, column: '房间', code: 'NO_ROWS', message: '工作簿中没有可导入的房间。' });
  for (const row of parsed.rows) {
    const error = (column: string, code: string, message: string) => errors.push({ rowNumber: row.rowNumber, column, code, message });
    const building = buildings.find((b) => b.name === row.buildingName);
    const floor = building ? floors.find((f) => f.building_id === building.id && f.name === row.floorName) : undefined;
    const type = row.roomTypeName ? types.find((t) => t.name === row.roomTypeName) : undefined;
    if (!building) error('楼栋', 'BUILDING_NOT_FOUND', '楼栋不存在或已归档，请先维护楼栋。');
    if (!floor) error('楼层', 'FLOOR_NOT_FOUND', '楼栋下没有未归档的同名楼层，请先维护楼层。');
    if (row.kind === 'GUEST' && !type) error('房型', 'ROOM_TYPE_NOT_FOUND', '客房房型不存在或已归档，请先维护房型。');
    if (row.kind === 'UTILITY' && (row.bedCount !== null || row.roomTypeName !== null || row.genderPolicyOverride !== null)) error('类别', 'UTILITY_HAS_BEDS', '辅助房不填写床位数、房型或性别规则。');
    const key = JSON.stringify([building?.id, row.number]);
    if (seen.has(key) || (building && rooms.some((r) => r.building_id === building.id && r.number === row.number))) error('房号', 'ROOM_DUPLICATE', '同一楼栋中未归档的房间已使用此房号，或工作簿内房号重复。');
    seen.add(key);
    if (!building || !floor || (row.kind === 'GUEST' && !type)) continue;
    normalized.push({ ...row, buildingId: building.id, floorId: floor.id, roomTypeId: type?.id ?? null });
    for (const snap of [{ table: 'building' as const, id: building.id, version: building.version }, { table: 'floor' as const, id: floor.id, version: floor.version }, ...(type ? [{ table: 'room_type' as const, id: type.id, version: type.version }] : [])]) snapshots.set(`${snap.table}:${snap.id}`, snap);
  }
  const batchId = randomUUID(); const contentHash = createHash('sha256').update(bytes).digest('hex'); const expires = new Date(Date.now() + 30 * 60 * 1000);
  const response = ImportPreviewResponseSchema.parse({ batchId, contentHash, expiresAt: expires.toISOString(), rows: parsed.rows, errors, canCommit: errors.length === 0 });
  await db.insertInto('inventory_import_batch').values({ id: batchId, actor_id: actor, content_hash: contentHash, normalized_rows: sql<JsonValue>`${JSON.stringify(normalized)}::jsonb`, preview: asJson(response), expected_versions: sql<JsonValue>`${JSON.stringify([...snapshots.values()])}::jsonb`, imported_response: null, expires_at: expires }).execute();
  return { status: 200, body: asJson(response), entityType: 'inventory_import_batch', entityId: batchId, beforeAfter: { preview: true, rowCount: parsed.rows.length, errorCount: errors.length, contentHash }, notify: false };
}
export async function commitImport(db: Transaction<Database>, facts: InventoryFactsSource, actor: string, batchId: string, contentHash: string, requestId: string): Promise<InventoryChange> {
  const batch = await db.selectFrom('inventory_import_batch').selectAll().where('id', '=', batchId).where('actor_id', '=', actor).forUpdate().executeTakeFirst();
  if (!batch) throw new ApiFailure(404, 'NOT_FOUND');
  if (batch.retired_at) throw new ApiFailure(410, 'RETAINED_DATA_EXPIRED');
  if (batch.content_hash !== contentHash) throw new ApiFailure(409, 'IMPORT_STALE');
  if (batch.state === 'IMPORTED') return { status: 200, body: asJson(ImportCommitResponseSchema.parse(batch.imported_response)), entityType: 'inventory_import_batch', entityId: batchId, beforeAfter: { replay: true }, notify: false, recordAudit: false };
  if (batch.expires_at.getTime() <= Date.now()) throw new ApiFailure(409, 'IMPORT_EXPIRED');
  const preview = ImportPreviewResponseSchema.parse(batch.preview);
  if (!preview.canCommit) throw new ApiFailure(400, 'IMPORT_INVALID', { errors: preview.errors });
  const rows = z.array(ResolvedRowSchema).max(2000).parse(batch.normalized_rows);
  const snapshots = z.array(SnapshotSchema).parse(batch.expected_versions);
  for (const table of ['building', 'floor', 'room_type'] as const) {
    const relevant = snapshots.filter((s) => s.table === table);
    await lockCatalog(db, table, relevant.map((s) => s.id));
    for (const snapshot of relevant) {
      const current = await db.selectFrom(table).select(['version', 'archived_at']).where('id', '=', snapshot.id).executeTakeFirst();
      if (!current || current.archived_at !== null || current.version !== snapshot.version) throw new ApiFailure(409, 'IMPORT_STALE', { reason: '预检后引用的楼栋、楼层或房型已经更新，请重新预检。' });
    }
  }
  const roomIds: string[] = [];
  for (const row of rows) {
    const input = CreateRoomSchema.parse({ buildingId: row.buildingId, floorId: row.floorId, roomTypeId: row.roomTypeId, number: row.number, kind: row.kind, genderPolicyOverride: row.genderPolicyOverride, lockCode: row.lockCode, tags: row.tags, position: row.position });
    const created = await saveRoom(db, facts, input, undefined, row.bedCount === null ? undefined : Array.from({ length: row.bedCount }, (_, i) => `${i + 1}号床`)); roomIds.push(created.entityId);
    await db.insertInto('audit_event').values({ actor_id: actor, action: 'inventory.room.imported', entity_type: 'room', entity_id: created.entityId, before_after: asJson(redactSensitive(created.beforeAfter)), request_id: requestId }).execute();
  }
  const response = ImportCommitResponseSchema.parse({ batchId, createdCount: roomIds.length, roomIds });
  await db.updateTable('inventory_import_batch').set({ state: 'IMPORTED', imported_response: asJson(response), imported_at: new Date() }).where('id', '=', batchId).execute();
  return { status: 200, body: asJson(response), entityType: 'inventory_import_batch', entityId: batchId, beforeAfter: { before: { state: 'PREVIEW' }, after: { state: 'IMPORTED', createdCount: roomIds.length, roomIds } } };
}
