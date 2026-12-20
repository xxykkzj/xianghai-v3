import ExcelJS from 'exceljs';
import { INVENTORY_PRIVACY_MESSAGE, InventoryImportRowSchema, type ImportRowError, type InventoryImportRow } from '@hms/contracts';

export const INVENTORY_HEADERS = ['楼栋', '楼层', '房型', '房号', '类别', '床位数', '性别规则', '门锁代号', '标签', '横坐标', '纵坐标', '宽度', '高度'] as const;
export const INVENTORY_IMPORT_LIMITS = { compressedBytes: 2 * 1024 * 1024, totalBytes: 20 * 1024 * 1024, entryBytes: 8 * 1024 * 1024, entries: 128, rows: 2000, xmlNodes: 200000 } as const;
type ParseResult = { rows: InventoryImportRow[]; errors: ImportRowError[] };
import { WorkbookError, validateWorkbookArchive, decodeBoundedBase64Upload } from './workbook-safety.js';
export { decodeBoundedBase64Upload };
function invalid(): never { throw new WorkbookError('WORKBOOK_INVALID', '文件不是可导入的有效 XLSX，请使用系统模板。'); }
function limit(): never { throw new WorkbookError('WORKBOOK_LIMIT', '文件超过安全解析上限，请拆成每批不超过 2000 行的简单表格。'); }

export async function createInventoryWorkbookTemplate(): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook(); book.creator = '香海禅寺客房系统';
  const sheet = book.addWorksheet('房间', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRow([...INVENTORY_HEADERS]);
  const notes = ['已建立的楼栋名称，例如合成楼。', '该楼栋下已建立的楼层名称。', '已建立的房型名称；辅助房可留空。', '房号按文本填写，例如001；同一楼栋不能重复。', '客房或辅助房。', '正整数1至100；客房留空继承房型默认；辅助房必须留空。', '男众、女众、不限；留空继承房型。', '可留空；仅保存门锁代号，不连接设备。', '以中文或英文逗号分隔；可留空。', '位置均为0至1的小数，四列同时填写或同时留空。', '位置均为0至1的小数。', '正小数；横坐标加宽度不能超过1。', '正小数；纵坐标加高度不能超过1。'];
  INVENTORY_HEADERS.forEach((_header, index) => { const cell = sheet.getCell(1, index + 1); cell.note = notes[index] ?? ''; cell.font = { bold: true }; sheet.getColumn(index + 1).width = index < 4 ? 22 : 18; });
  sheet.getColumn(4).numFmt = '@';
  return new Uint8Array(await book.xlsx.writeBuffer());
}

const fieldColumns: Record<string, string> = { buildingName: '楼栋', floorName: '楼层', roomTypeName: '房型', number: '房号', kind: '类别', bedCount: '床位数', genderPolicyOverride: '性别规则', lockCode: '门锁代号', tags: '标签', position: '横坐标' };
const fieldErrors: Record<string, string> = { buildingName: '请填写不超过100字的楼栋名称。', floorName: '请填写不超过100字的楼层名称。', roomTypeName: '请填写有效的房型名称。', number: '房号必须按文本填写，且不超过40字。', kind: '类别只能填写客房或辅助房。', bedCount: '床位数必须是1至100的整数，或留空继承房型。', genderPolicyOverride: '性别规则只能填写男众、女众、不限，或留空继承。', lockCode: '门锁代号不能超过100字。', tags: '标签不能重复，每项不超过30字，最多20项。', position: '位置须为四个0至1小数，完整填写且不能超出平面图。' };
function textCell(value: ExcelJS.CellValue): string | null { return value === null || value === undefined || value === '' ? null : typeof value === 'string' ? value.trim() || null : null; }
function numericCell(value: ExcelJS.CellValue): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value.trim())) return Number(value);
  return Number.NaN;
}
export async function parseInventoryWorkbook(bytes: Uint8Array): Promise<ParseResult> {
  try {
    await validateWorkbookArchive(bytes, { ...INVENTORY_IMPORT_LIMITS, headers: INVENTORY_HEADERS });
    const book = new ExcelJS.Workbook(); await book.xlsx.load(Uint8Array.from(bytes).buffer);
    if (book.worksheets.length !== 1 || book.worksheets[0]?.name !== '房间') throw new WorkbookError('SHEET_INVALID', '只接受一个名为“房间”的工作表，请使用系统模板。');
    const sheet = book.worksheets[0]; if (!sheet) invalid();
    if (sheet.columnCount > INVENTORY_HEADERS.length || INVENTORY_HEADERS.some((header, index) => sheet.getCell(1, index + 1).value !== header)) throw new WorkbookError('HEADER_INVALID', '表头或列顺序不符，请使用系统模板，不要删除或添加列。');
    if (sheet.rowCount > INVENTORY_IMPORT_LIMITS.rows + 1) limit();
    const rows: InventoryImportRow[] = []; const errors: ImportRowError[] = []; const keys = new Set<string>();
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const cells = INVENTORY_HEADERS.map((_header, index) => sheet.getCell(rowNumber, index + 1).value);
      if (cells.every((value) => value === null || value === undefined || value === '')) continue;
      const badObject = cells.findIndex((value) => typeof value === 'object' && value !== null || typeof value === 'boolean');
      if (badObject !== -1) { errors.push({ rowNumber, column: INVENTORY_HEADERS[badObject] ?? '文件', code: 'CELL_TYPE_INVALID', message: '只接受纯文本和数字，请去掉公式、链接、日期或富文本。' }); continue; }
      const wrongText = cells.findIndex((value, index) => index < 9 && index !== 5 && value !== null && value !== undefined && typeof value !== 'string');
      if (wrongText !== -1) { errors.push({ rowNumber, column: INVENTORY_HEADERS[wrongText] ?? '文件', code: 'CELL_TYPE_INVALID', message: '这一列请按文本填写，不能用数字代替。' }); continue; }
      const values = cells.map(textCell);
      const kind = values[4] === '客房' ? 'GUEST' : values[4] === '辅助房' ? 'UTILITY' : values[4];
      const gender = values[6] === '男众' ? 'MALE' : values[6] === '女众' ? 'FEMALE' : values[6] === '不限' ? 'ANY' : values[6];
      const coords = cells.slice(9).map(numericCell);
      const data = { rowNumber, buildingName: values[0], floorName: values[1], roomTypeName: values[2], number: values[3], kind,
        bedCount: numericCell(cells[5]), genderPolicyOverride: gender, lockCode: values[7], tags: (values[8] ?? '').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
        position: coords.every((value) => value === null) ? null : { x: coords[0], y: coords[1], width: coords[2], height: coords[3] } };
      const parsed = InventoryImportRowSchema.safeParse(data);
      if (!parsed.success) {
        const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
        for (const field of fields) errors.push({ rowNumber, column: fieldColumns[field] ?? '文件', code: 'FIELD_INVALID', message: parsed.error.issues.some((issue) => String(issue.path[0]) === field && issue.message === INVENTORY_PRIVACY_MESSAGE) ? INVENTORY_PRIVACY_MESSAGE : fieldErrors[field] ?? '字段不符合要求，请核对。' });
        continue;
      }
      if (parsed.data.kind === 'GUEST' && parsed.data.roomTypeName === null) { errors.push({ rowNumber, column: '房型', code: 'ROOM_TYPE_REQUIRED', message: '客房必须选择已建立的房型。' }); continue; }
      if (parsed.data.kind === 'UTILITY' && parsed.data.bedCount !== null) { errors.push({ rowNumber, column: '床位数', code: 'UTILITY_NOT_LODGING', message: '辅助房不能设置床位。' }); continue; }
      const key = JSON.stringify([parsed.data.buildingName, parsed.data.number]);
      if (keys.has(key)) errors.push({ rowNumber, column: '房号', code: 'DUPLICATE_ROOM', message: '同一批次内该楼栋的房号重复。' }); else { keys.add(key); rows.push(parsed.data); }
    }
    if (rows.length === 0 && errors.length === 0) errors.push({ rowNumber: 0, column: '文件', code: 'EMPTY_WORKBOOK', message: '表格没有可导入的房间，请从第二行填写。' });
    return { rows, errors };
  } catch (error: unknown) {
    // Library errors may contain workbook cell text or archive metadata; never propagate them into API errors or logs.
    return { rows: [], errors: [error instanceof WorkbookError ? error.detail() : { rowNumber: 0, column: '文件', code: 'WORKBOOK_INVALID', message: '文件不是可导入的有效 XLSX，请使用系统模板。' }] };
  }
}
