import { createHash, randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { CardBatchListSchema, LedgerImportPreviewSchema, LedgerImportResultSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';

const origin = 'http://127.0.0.1:5173';
const endpoint = '/api/card-batches/imports';
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let admin: Awaited<ReturnType<typeof login>>;
let front: Awaited<ReturnType<typeof login>>;

async function login(staffId: string) {
  const result = await app.app.inject({ method: 'POST', url: '/api/dev/login',
    headers: { origin, 'idempotency-key': randomUUID() },
    payload: { staffId: '00000000-0000-4000-8000-00000000000' + staffId } });
  expect(result.statusCode).toBe(201);
  return { cookie: result.cookies.map(cookie => cookie.name + '=' + cookie.value).join('; '),
    'x-csrf-token': result.json<{ csrfToken: string }>().csrfToken };
}

beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-ledger-import-session-key', personalData: integrationPersonalDataConfig() });
  admin = await login('1');
  front = await login('2');
});
afterAll(async () => { await app?.close(); });

function post(path: string, payload: object, session = admin, key: string = randomUUID()) {
  return app.app.inject({ method: 'POST', url: endpoint + path, payload, headers: { origin, ...session, 'idempotency-key': key } });
}

async function previewWorkbook(book: ExcelJS.Workbook) {
  const response = await post('/preview', {
    filename: '合成重导.xlsx', contentBase64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64'),
  });
  expect(response.statusCode, response.body).toBe(200);
  return LedgerImportPreviewSchema.parse(response.json());
}

async function commitRows(id: string, rowNumbers: number[]) {
  const response = await post(`/${id}/commit`, { rows: rowNumbers.map(rowNumber => ({ rowNumber, roomIds: [] })) });
  expect(response.statusCode, response.body).toBe(200);
  return LedgerImportResultSchema.parse(response.json());
}

it('LED-07 管理员逐行预览确认，已撤与未选房间不关联，历史批次可查且不占房', async () => {
  const db = app.runtime.db;
  const building = randomUUID(), floor = randomUUID(), roomType = randomUUID();
  const one = randomUUID(), two = randomUUID(), three = randomUUID();
  const rooms = [one, two, three];
  const numbers = rooms.map(id => '合成' + id.slice(0, 8));
  const recipient = '合成领卡人 ' + one.slice(0, 8);
  await db.transaction().execute(async trx => {
    await trx.insertInto('building').values({ id: building, name: '合成楼 ' + building, key_mode: 'MANUAL' }).execute();
    await trx.insertInto('floor').values({ id: floor, building_id: building, name: '合成层' }).execute();
    await trx.insertInto('room_type').values({ id: roomType, name: '合成类 ' + roomType, default_bed_count: 1, gender_policy: 'ANY' }).execute();
    await trx.insertInto('room').values(rooms.map((roomId, index) => ({
      id: roomId, building_id: building, floor_id: floor, room_type_id: roomType, number: numbers[index]!, kind: 'GUEST' as const,
    }))).execute();
    await trx.insertInto('bed').values(rooms.map(roomId => ({ id: randomUUID(), room_id: roomId, label: '合成床' }))).execute();
  });
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow(['序号', '卡号', '人数/房卡数', '制卡时间', '注册/注销', '做卡人', '时效', '功能', '使用部门/使用人', '领卡人', '卡状态', '备注']);
  sheet.addRow([1, null, 2, '2026年10月1日', '注册', '合成制卡人', '2026年10月2日', '宾客卡', '', recipient, '', {
    richText: [{ text: ` ${numbers[0]}女、${numbers[1]}男\n` }, { text: numbers[2]!, font: { strike: true } }, { text: ' 未知房  ' }],
  }]);
  sheet.addRow([2, null, 3, '2026年10月1日', '注销', '', '2026年10月2日', '访客', '合成团队', recipient, '已注销']);
  sheet.addRow([3, null, 1, '2026年10月1日', '', '', '2026年10月2日', '宾客卡', '', recipient]);
  sheet.addRow([4, null, 1, '2026年2月30日', '', '', '2026年10月2日', '访客', '', recipient]);
  const upload = { filename: '合成房卡.xlsx', contentBase64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64') };
  expect((await post('/preview', upload, front)).statusCode).toBe(403);
  const previewKey = randomUUID();
  const response = await post('/preview', upload, admin, previewKey);
  expect(response.statusCode, response.body).toBe(200);
  const preview = LedgerImportPreviewSchema.parse(response.json());
  expect((await post('/preview', upload, admin, previewKey)).json()).toEqual(preview);
  expect(preview.errors).toMatchObject([{ rowNumber: 6, column: '制卡时间' }]);
  expect(preview.rows[0]?.rooms).toMatchObject([
    { state: 'candidate', gender: 'FEMALE', candidates: [{ roomId: one }] },
    { state: 'candidate', gender: 'MALE', candidates: [{ roomId: two }] },
    { state: 'withdrawn', candidates: [] }, { state: 'unrecognized', text: '未知房', candidates: [] },
  ]);
  const path = `/${preview.previewId}/commit`;
  const input = { rows: [{ rowNumber: 3, roomIds: [one] }, { rowNumber: 4, roomIds: [] }] };
  expect((await post(path, input, front)).statusCode).toBe(403);
  expect((await post(path, { rows: [{ rowNumber: 3, roomIds: [three] }] })).json()).toMatchObject({
    code: 'IMPORT_INVALID', details: { errors: [{ rowNumber: 3, column: '备注' }] },
  });
  expect((await post(path, { rows: [{ rowNumber: 6, roomIds: [] }] })).statusCode).toBe(400);
  const key = randomUUID();
  const [saved, replay] = await Promise.all([post(path, input, admin, key), post(path, input, admin, key)]);
  expect(saved.statusCode, saved.body).toBe(200);
  expect(LedgerImportResultSchema.parse(saved.json())).toEqual({ imported: 2, duplicates: 0, skipped: 2 });
  expect(replay.json()).toEqual(saved.json());
  const again = LedgerImportPreviewSchema.parse((await post('/preview', upload)).json());
  const repeated = await post(`/${again.previewId}/commit`, input);
  expect(repeated.json()).toEqual({ imported: 0, duplicates: 2, skipped: 2 });

  const batches = await db.selectFrom('card_batch').selectAll().where('recipient_name', '=', recipient).orderBy('card_count').execute();
  expect(batches).toMatchObject([
    { source: 'IMPORT', headcount: null, card_count: 2, needs_review: true, returned_count: 0,
      issued_at: new Date('2026-09-30T16:00:00Z'), imported_issuer_name: '合成制卡人',
      remarks: ` ${numbers[0]}女、${numbers[1]}男\n${numbers[2]} 未知房  `, imported_withdrawn_rooms: [numbers[2]] },
    { source: 'IMPORT', headcount: null, card_count: 3, needs_review: false, returned_count: 3, marked_disabled_in_lock: true },
  ]);
  const ids = batches.map(batch => batch.id);
  expect(await db.selectFrom('card_batch_room').selectAll().where('batch_id', 'in', ids).execute()).toMatchObject([
    { batch_id: ids[0], room_id: one, stay_id: null },
  ]);
  expect(await db.selectFrom('card_batch_number').selectAll().where('batch_id', 'in', ids).execute()).toEqual([]);
  expect(await db.selectFrom('room_stay').select('id').where('room_id', 'in', rooms).execute()).toEqual([]);
  expect(await db.selectFrom('task').select('id').where('room_id', 'in', rooms).execute()).toEqual([]);
  expect(await db.selectFrom('audit_event').select('entity_id').where('action', '=', 'reservation.ledger.imported')
    .where('entity_id', 'in', ids).execute()).toHaveLength(2);
  const listing = await app.app.inject({ method: 'POST', url: '/api/card-batches/search',
    headers: { origin, ...front, 'idempotency-key': randomUUID() }, payload: { q: numbers[0]!, status: 'all' } });
  const { items } = CardBatchListSchema.parse(listing.json());
  expect(items).toMatchObject([{ id: ids[0], source: 'IMPORT', needsReview: true, issuedByName: '合成制卡人', withdrawnRoomTokens: [numbers[2]] }]);
  const edit = await app.app.inject({ method: 'PATCH', url: `/api/card-batches/${ids[0]}/rooms`,
    headers: { origin, ...front, 'idempotency-key': randomUUID() }, payload: { action: 'add', rooms: [{ roomId: two }] } });
  expect(edit.statusCode).toBe(409);
});

it('LED-07 修正一个日期后重导整份工作簿，只新增修好的行', async () => {
  const recipient = '合成重导领卡人 ' + randomUUID().slice(0, 8);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow(['序号', '卡号', '人数/房卡数', '制卡时间', '注册/注销', '做卡人', '时效', '功能', '使用部门/使用人', '领卡人', '卡状态', '备注']);
  sheet.addRow([1, null, 1, new Date('2026-10-01T00:00:00Z'), '', '', '2026年10月7日', '访客', '', recipient]);
  sheet.addRow([2, null, 2, '2026年10月1日', '', '', '2026年10月7日', '访客', '', recipient]);
  sheet.addRow([3, null, 1, '2026年2月30日', '', '', '2026年10月7日', '访客', '', recipient]);
  const first = await previewWorkbook(book);
  expect(first.errors).toMatchObject([{ rowNumber: 5, column: '制卡时间' }]);
  expect(await commitRows(first.previewId, [3, 4])).toEqual({ imported: 2, duplicates: 0, skipped: 1 });

  const db = app.runtime.db;
  await db.updateTable('card_batch').set({ import_fingerprint: randomUUID().replaceAll('-', '').repeat(2), returned_count: 1 })
    .where('recipient_name', '=', recipient).where('card_count', '=', 1).executeTakeFirstOrThrow();
  sheet.getCell('D5').value = '2026年10月2日';
  const corrected = await previewWorkbook(book);
  expect(corrected.errors).toEqual([]);
  expect(corrected.rows.map(row => row.match)).toEqual(['duplicate', 'duplicate', 'similar']);
  expect(await commitRows(corrected.previewId, [3, 4, 5])).toEqual({ imported: 1, duplicates: 2, skipped: 0 });
  expect(await db.selectFrom('card_batch').select(['card_count', 'issued_at'])
    .where('recipient_name', '=', recipient).orderBy('issued_at').orderBy('card_count').execute()).toEqual([
    { card_count: 1, issued_at: new Date('2026-09-30T16:00:00Z') },
    { card_count: 2, issued_at: new Date('2026-09-30T16:00:00Z') },
    { card_count: 1, issued_at: new Date('2026-10-01T16:00:00Z') },
  ]);
});

it('LED-07 旧指纹仍去重，到期日、做卡人、房号或注销状态不同的行可各自导入', async () => {
  const recipient = '合成去重领卡人 ' + randomUUID().slice(0, 8);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow(['序号', '卡号', '人数/房卡数', '制卡时间', '注册/注销', '做卡人', '时效', '功能', '使用部门/使用人', '领卡人', '卡状态', '备注']);
  const original = [1, null, 1, '2026年10月1日', '', '合成制卡人甲', '2026年10月7日', '访客', '', recipient, '', '合成房甲'];
  const initialRow = sheet.addRow(original);
  initialRow.getCell('L').font = { strike: true };
  const initial = await previewWorkbook(book);
  expect(await commitRows(initial.previewId, [3])).toEqual({ imported: 1, duplicates: 0, skipped: 0 });

  const db = app.runtime.db;
  const oldKey = ['2026-10-01', 1, 'VISITOR', '', recipient, '合成房甲', true];
  await db.updateTable('card_batch').set({ import_fingerprint: createHash('sha256').update(JSON.stringify(oldKey)).digest('hex') })
    .where('recipient_name', '=', recipient).executeTakeFirstOrThrow();
  const repeat = await previewWorkbook(book);
  expect(repeat.rows.map(row => row.match)).toEqual(['duplicate']);
  expect(await commitRows(repeat.previewId, [3])).toEqual({ imported: 0, duplicates: 1, skipped: 0 });

  const expiry = [...original];
  expiry[6] = '2026年10月8日';
  const issuer = [...original];
  issuer[5] = '合成制卡人乙';
  const room = [...original];
  room[11] = '合成房乙';
  const cancelled = [...original];
  cancelled[10] = '已注销';
  for (const values of [expiry, issuer, room, cancelled, expiry]) {
    sheet.addRow(values).getCell('L').font = { strike: true };
  }
  const variants = await previewWorkbook(book);
  expect(variants.rows.map(row => row.match)).toEqual(['duplicate', 'similar', 'similar', 'similar', 'similar', 'similar']);
  expect(await commitRows(variants.previewId, [3, 4, 5, 6, 7, 8])).toEqual({ imported: 4, duplicates: 2, skipped: 0 });
  expect(await db.selectFrom('card_batch').select('expires_on').where('recipient_name', '=', recipient)
    .orderBy('expires_on').execute()).toEqual([
    { expires_on: '2026-10-07' }, { expires_on: '2026-10-07' }, { expires_on: '2026-10-07' },
    { expires_on: '2026-10-07' }, { expires_on: '2026-10-08' },
  ]);
});

it('LED-07 旧批次仅更正房号删除线时提示相似，确认后新增，原样重导仍去重', async () => {
  const recipient = '合成删线领卡人 ' + randomUUID().slice(0, 8);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow(['序号', '卡号', '人数/房卡数', '制卡时间', '注册/注销', '做卡人', '时效', '功能', '使用部门/使用人', '领卡人', '卡状态', '备注']);
  sheet.addRow([1, null, 1, '2026年10月1日', '', '', '2026年10月7日', '访客', '', recipient, '', '合成房甲']);
  const initial = await previewWorkbook(book);
  expect(await commitRows(initial.previewId, [3])).toEqual({ imported: 1, duplicates: 0, skipped: 0 });
  await app.runtime.db.updateTable('card_batch').set({ import_fingerprint: randomUUID().replaceAll('-', '').repeat(2) })
    .where('recipient_name', '=', recipient).executeTakeFirstOrThrow();

  const cell = sheet.getCell('L3');
  cell.value = { richText: [{ text: '合成', font: { strike: true } }, { text: '房甲' }] };
  const partial = await previewWorkbook(book);
  expect(partial.rows[0]).toMatchObject({ match: 'similar', rooms: [{ strike: 'partial', state: 'unrecognized' }] });
  expect(await commitRows(partial.previewId, [3])).toEqual({ imported: 1, duplicates: 0, skipped: 0 });
  const partialRepeat = await previewWorkbook(book);
  expect(partialRepeat.rows[0]?.match).toBe('duplicate');
  expect(await commitRows(partialRepeat.previewId, [3])).toEqual({ imported: 0, duplicates: 1, skipped: 0 });

  cell.value = '合成房甲';
  cell.font = { strike: true };
  const full = await previewWorkbook(book);
  expect(full.rows[0]).toMatchObject({ match: 'similar', rooms: [{ strike: 'full', state: 'withdrawn' }] });
  expect(await commitRows(full.previewId, [3])).toEqual({ imported: 1, duplicates: 0, skipped: 0 });
  const repeat = await previewWorkbook(book);
  expect(repeat.rows[0]?.match).toBe('duplicate');
  expect(await commitRows(repeat.previewId, [3])).toEqual({ imported: 0, duplicates: 1, skipped: 0 });
  const batches = await app.runtime.db.selectFrom('card_batch').select('imported_withdrawn_rooms')
    .where('recipient_name', '=', recipient).execute();
  expect(batches).toHaveLength(3);
  expect(batches.filter(batch => batch.imported_withdrawn_rooms.length)).toEqual([{ imported_withdrawn_rooms: ['合成房甲'] }]);
});
