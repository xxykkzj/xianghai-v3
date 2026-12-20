import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { crc32, deflateRawSync } from 'node:zlib';
import { INVENTORY_HEADERS, createInventoryWorkbookTemplate, parseInventoryWorkbook, decodeBoundedBase64Upload } from '../src/server/inventory-workbook.js';
async function workbook(rows: unknown[][]): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('房间');
  sheet.addRow([...INVENTORY_HEADERS]); for (const row of rows) sheet.addRow(row);
  return new Uint8Array(await book.xlsx.writeBuffer());
}
const valid = ['合成楼', '一层', '合成双床房', '001', '客房', 2, '', 'SYN-001', '安静,朝南', 0.1, 0.2, 0.2, 0.3];
/** Test ZIP generator permits malformed metadata that normal workbook writers do not emit. */
function archive(name: string, content: string, declaredSize?: number): Uint8Array {
  const raw = Buffer.from(content); const encoded = deflateRawSync(raw); const filename = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(encoded.length, 18); local.writeUInt32LE(declaredSize ?? raw.length, 22); local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc32(raw), 16); central.writeUInt32LE(encoded.length, 20); central.writeUInt32LE(declaredSize ?? raw.length, 24); central.writeUInt16LE(filename.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + filename.length, 12); end.writeUInt32LE(local.length + filename.length + encoded.length, 16);
  return Buffer.concat([local, filename, encoded, central, filename, end]);
}
describe('INV-01 bounded real XLSX import', () => {
  it('creates a real ZIP-based xlsx template with exactly the supported headers and column notes', async () => {
    const bytes = await createInventoryWorkbookTemplate(); expect([...bytes.slice(0, 2)]).toEqual([0x50, 0x4b]);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(bytes.buffer as ArrayBuffer);
    expect(book.worksheets).toHaveLength(1); expect(book.getWorksheet('房间')?.getRow(1).values).toEqual([undefined, ...INVENTORY_HEADERS]);
    expect(book.getWorksheet('房间')?.getCell('D1').note).toBeTruthy();
  });
  it('accepts the generated template archive and reports only its deliberately empty content', async () => {
    expect((await parseInventoryWorkbook(await createInventoryWorkbookTemplate())).errors).toEqual([expect.objectContaining({ code: 'EMPTY_WORKBOOK' })]);
  });
  it('rejects range-based validation features before the workbook library expands them', async () => {
    const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('房间'); sheet.addRow([...INVENTORY_HEADERS]);
    const hugeRange = archive('xl/worksheets/sheet1.xml', '<worksheet><dataValidations><dataValidation sqref="A1:XFD1048576"/></dataValidations></worksheet>');
    expect((await parseInventoryWorkbook(hugeRange)).errors[0]?.code).toBe('WORKBOOK_FEATURE_UNSUPPORTED');
    sheet.getCell('A2').dataValidation = { type: 'whole', operator: 'between', formulae: [1, 2] };
    expect((await parseInventoryWorkbook(new Uint8Array(await book.xlsx.writeBuffer()))).errors[0]?.code).toBe('WORKBOOK_FEATURE_UNSUPPORTED');
  });
  it('preserves leading zero room numbers, inheritance, numeric beds and normalized coordinates', async () => {
    const parsed = await parseInventoryWorkbook(await workbook([valid]));
    expect(parsed.errors).toEqual([]); expect(parsed.rows).toEqual([{ rowNumber: 2, buildingName: '合成楼', floorName: '一层', roomTypeName: '合成双床房', number: '001', kind: 'GUEST', bedCount: 2, genderPolicyOverride: null, lockCode: 'SYN-001', tags: ['安静', '朝南'], position: { x: 0.1, y: 0.2, width: 0.2, height: 0.3 } }]);
  });
  it('reports row/column codes for invalid fields and duplicate building room numbers', async () => {
    const bad = [...valid]; bad[5] = 1.5; bad[9] = 0.95;
    const result = await parseInventoryWorkbook(await workbook([valid, valid, bad]));
    expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rowNumber: 3, column: '房号', code: 'DUPLICATE_ROOM' }), expect.objectContaining({ rowNumber: 4, column: '床位数' }), expect.objectContaining({ rowNumber: 4, column: '横坐标' })]));
  });
  it('does not retain personal numbers in parsed rows or row-level error messages', async () => {
    const syntheticPhone = `138${'0'.repeat(8)}`; const row = [...valid]; row[8] = syntheticPhone;
    const result = await parseInventoryWorkbook(await workbook([row]));
    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([expect.objectContaining({ rowNumber: 2, column: '标签', message: '房源资料请勿填写身份证号或联系电话，请使用专用客档功能。' })]);
    expect(JSON.stringify(result)).not.toContain(syntheticPhone);
  });
  it('rejects formula cells including cached results, hyperlinks, rich objects and rows beyond the boundary', async () => {
    for (const value of [{ formula: '1+1', result: 2 }, { text: '合成楼', hyperlink: 'https://example.invalid/' }, { richText: [{ text: '合成楼' }] }]) {
      const row = [...valid] as unknown[]; row[0] = value;
      expect((await parseInventoryWorkbook(await workbook([row]))).errors.length).toBeGreaterThan(0);
    }
    const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('房间'); sheet.addRow([...INVENTORY_HEADERS]); sheet.getCell('A1000000').value = '合成楼';
    expect((await parseInventoryWorkbook(new Uint8Array(await book.xlsx.writeBuffer()))).errors[0]?.code).toBe('WORKBOOK_LIMIT');
  });
  it('rejects a wrong sheet, modified headers, empty content and non-XLSX bytes', async () => {
    expect((await parseInventoryWorkbook(await workbook([]))).errors[0]?.code).toBe('EMPTY_WORKBOOK');
    expect((await parseInventoryWorkbook(Buffer.from('楼栋,楼层,房号'))).errors[0]?.code).toBe('WORKBOOK_INVALID');
    const book = new ExcelJS.Workbook(); book.addWorksheet('别的表').addRow([...INVENTORY_HEADERS]);
    expect((await parseInventoryWorkbook(new Uint8Array(await book.xlsx.writeBuffer()))).errors[0]?.code).toBe('SHEET_INVALID');
    const wrong = new ExcelJS.Workbook(); wrong.addWorksheet('房间').addRow(['房号']);
    expect((await parseInventoryWorkbook(new Uint8Array(await wrong.xlsx.writeBuffer()))).errors[0]?.code).toBe('HEADER_INVALID');
  });
  it('rejects ZIP bombs, mismatched inflated sizes, traversal, external links and DTD before ExcelJS allocation', async () => {
    const cases = [archive('xl/worksheets/sheet1.xml', 'a'.repeat(9 * 1024 * 1024)), archive('xl/worksheets/sheet1.xml', '<worksheet>' + 'a'.repeat(2000) + '</worksheet>', 30), archive('../escape.xml', '<a/>'), archive('xl/externalLinks/link.xml', '<a/>'), archive('xl/workbook.xml', '<!DOCTYPE a [<!ENTITY x "a">]><a>&x;</a>')];
    for (const bytes of cases) expect((await parseInventoryWorkbook(bytes)).errors.length).toBeGreaterThan(0);
  });
  it('rejects conflicting central/local ZIP names before invoking the workbook reader', async () => {
    const bytes = Buffer.from(await workbook([valid]));
    const sheetName = Buffer.from('xl/worksheets/sheet1.xml');
    const offset = bytes.indexOf(sheetName); expect(offset).toBeGreaterThan(0);
    Buffer.from('xl/worksheets/other1.xml').copy(bytes, offset);
    const reader = vi.spyOn(ExcelJS.Workbook.prototype, 'xlsx', 'get');
    try {
      expect((await parseInventoryWorkbook(bytes)).errors[0]?.code).toBe('WORKBOOK_INVALID');
      expect(reader).not.toHaveBeenCalled();
    } finally { reader.mockRestore(); }
  });
  it('strictly bounds and decodes canonical base64 without echoing raw contents in errors', () => {
    expect([...decodeBoundedBase64Upload('AQID')]).toEqual([1, 2, 3]);
    const maximum = Buffer.alloc(2 * 1024 * 1024, 42);
    expect(decodeBoundedBase64Upload(maximum.toString('base64')).byteLength).toBe(maximum.byteLength);
    for (const bad of ['AQID\n', 'AQ!D', 'AQ', 'AR==', '']) expect(() => decodeBoundedBase64Upload(bad)).toThrow();
    expect(() => decodeBoundedBase64Upload('AQID', 2)).toThrow();
    expect(() => decodeBoundedBase64Upload('A'.repeat(3 * 1024 * 1024))).toThrow();
  });
});
