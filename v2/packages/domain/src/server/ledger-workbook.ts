import ExcelJS from 'exceljs';
import {
  BusinessDateSchema, CreateCardBatchSchema, LedgerImportMaxRows, type LedgerImportPreview,
} from '@hms/contracts';
import { INVENTORY_IMPORT_LIMITS } from './inventory-workbook.js';
import { createProtectedPayloadVault, type ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
import { WorkbookError, validateWorkbookArchive } from './workbook-safety.js';

export const LEDGER_HEADERS = [
  '序号', '卡号', '人数/房卡数', '制卡时间', '注册/注销', '做卡人', '时效', '功能', '使用部门/使用人', '领卡人', '卡状态', '备注',
] as const;
const purposes = new Map([['访客', 'VISITOR'], ['宾客卡', 'GUEST'], ['宾客卡+班主任卡', 'GUEST_AND_LEADER']]);
type PreviewRow = LedgerImportPreview['rows'][number];
type RoomToken = Omit<PreviewRow['rooms'][number], 'state' | 'candidates'> & { strike: 'full' | 'partial' | 'none' };
type ParsedWorkbook = { rows: (Omit<PreviewRow, 'rooms' | 'match'> & { rooms: RoomToken[] })[]; errors: LedgerImportPreview['errors'] };
const fields = CreateCardBatchSchema.shape;

export function createLedgerImportVault(config: ProtectedPayloadVaultConfig) {
  return createProtectedPayloadVault(config, 'hms.ledger-import-preview.v1');
}

function text(value: ExcelJS.CellValue) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'richText' in value) return value.richText.map(run => run.text).join('');
  return value === null || value === undefined ? '' : null;
}

function businessDate(value: ExcelJS.CellValue) {
  if (value instanceof Date) return Number.isNaN(value.valueOf()) ? null : value.toISOString().slice(0, 10);
  const match = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/u.exec(text(value)?.trim() ?? '');
  return match ? [match[1], match[2]!.padStart(2, '0'), match[3]!.padStart(2, '0')].join('-') : null;
}

function roomTokens(cell: ExcelJS.Cell, remarks: string): RoomToken[] {
  const value = cell.value;
  const struck = new Uint8Array(remarks.length);
  if (cell.font?.strike === true) struck.fill(1);
  else if (value && typeof value === 'object' && 'richText' in value) {
    let offset = 0;
    for (const run of value.richText) {
      const end = offset + run.text.length;
      if (run.font?.strike === true) struck.fill(1, offset, end);
      offset = end;
    }
  }
  return Array.from(remarks.matchAll(/[^\s、]+/gu), match => {
    const raw = match[0];
    const roomNumber = raw.replace(/[男女]$/u, '');
    const gender = raw.endsWith('男') ? 'MALE' : raw.endsWith('女') ? 'FEMALE' : null;
    const style = struck.subarray(match.index, match.index + roomNumber.length);
    return { text: raw, roomNumber, gender, strike: style.length && style.every(Boolean) ? 'full' : style.some(Boolean) ? 'partial' : 'none' };
  });
}

function parseRow(sheet: ExcelJS.Worksheet, rowNumber: number, result: ParsedWorkbook) {
  const row = sheet.getRow(rowNumber);
  const cells = LEDGER_HEADERS.map((_, index) => row.getCell(index + 1).value);
  if (cells.every(cell => text(cell)?.trim() === '')) return;
  const error = (column: string, message: string) => result.errors.push({ rowNumber, column, code: 'FIELD_INVALID', message });
  const initialErrors = result.errors.length;
  const cardNumber = text(cells[1]);
  if (cardNumber?.trim() !== '') error('卡号', '旧台账的卡号应留空。');
  const count = cells[2];
  const cardCount = fields.cardCount.safeParse(typeof count === 'string' && /^\d+$/u.test(count.trim()) ? Number(count) : count);
  if (!cardCount.success) error('人数/房卡数', '请填写正整数卡数。');
  const issuedOn = BusinessDateSchema.safeParse(businessDate(cells[3]));
  if (!issuedOn.success) error('制卡时间', '请填写有效日期，例如 2026年10月1日。');
  const expiresOn = BusinessDateSchema.safeParse(businessDate(cells[6]));
  if (!expiresOn.success) error('时效', '请填写有效日期，例如 2026年10月1日。');
  const purpose = fields.purpose.safeParse(purposes.get(text(cells[7])?.trim() ?? ''));
  if (!purpose.success) error('功能', '请填写访客、宾客卡或宾客卡+班主任卡。');
  const status = text(cells[10])?.trim();
  if (status !== '' && status !== '已注销') error('卡状态', '请留空或填写已注销。');
  const issuerName = fields.teamName.safeParse(text(cells[5]));
  if (!issuerName.success) error('做卡人', '请核对做卡人，且勿填写号码等个人资料。');
  const teamName = fields.teamName.safeParse(text(cells[8]));
  if (!teamName.success) error('使用部门/使用人', '请核对团队名称，且勿填写号码等个人资料。');
  const recipientName = fields.recipientName.safeParse(text(cells[9]));
  if (!recipientName.success) error('领卡人', '请填写领卡人，且勿填写号码等个人资料。');
  const remarks = text(cells[11]);
  const validRemarks = remarks !== null && remarks.length <= 2000 && fields.remarks.safeParse(remarks).success;
  if (!validRemarks) error('备注', '请核对备注长度和格式，且勿填写号码等个人资料。');

  const data = result.errors.length === initialErrors && cardCount.success && issuedOn.success && expiresOn.success
    && purpose.success && issuerName.success && teamName.success && recipientName.success && validRemarks
    ? { cardCount: cardCount.data, issuedOn: issuedOn.data, expiresOn: expiresOn.data, purpose: purpose.data,
      issuerName: issuerName.data, teamName: teamName.data, recipientName: recipientName.data, remarks,
      headcount: null, cardNumbers: [] as [], returnedCount: status === '已注销' ? cardCount.data : 0, needsReview: status === '' }
    : null;
  result.rows.push({ rowNumber, hidden: row.hidden, data, rooms: validRemarks ? roomTokens(row.getCell(12), remarks) : [] });
}

export async function parseLedgerWorkbook(bytes: Uint8Array): Promise<ParsedWorkbook> {
  try {
    await validateWorkbookArchive(bytes, { ...INVENTORY_IMPORT_LIMITS, rows: LedgerImportMaxRows + 1, headers: LEDGER_HEADERS, mergedTitle: true });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(bytes).buffer);
    const sheets = workbook.worksheets.filter(sheet =>
      LEDGER_HEADERS.every((header, index) => text(sheet.getCell(2, index + 1).value)?.trim() === header));
    const sheet = sheets.length === 1 ? sheets[0] : undefined;
    if (!sheet) throw new WorkbookError('HEADER_INVALID', '请保留第二行的房卡汇总表头，且文件中只保留一张房卡汇总表。', 2);
    const result: ParsedWorkbook = { rows: [], errors: [] };
    for (let rowNumber = 3; rowNumber <= sheet.rowCount; rowNumber++) parseRow(sheet, rowNumber, result);
    if (!result.rows.length) throw new WorkbookError('EMPTY_WORKBOOK', '第三行起没有房卡记录。');
    return result;
  } catch (error) {
    return { rows: [], errors: [error instanceof WorkbookError ? error.detail() :
      { rowNumber: 0, column: '文件', code: 'WORKBOOK_INVALID', message: '无法读取 Excel .xlsx 文件。' }] };
  }
}
