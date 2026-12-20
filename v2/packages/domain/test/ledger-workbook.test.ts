import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { LEDGER_HEADERS, parseLedgerWorkbook } from '../src/server/ledger-workbook.js';

it('LED-07 保留原备注和格式识别结果，按 Excel 行号报告错误', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.mergeCells('A1:L1');
  sheet.getCell('A1').value = '房卡汇总';
  sheet.addRow([...LEDGER_HEADERS]);
  sheet.addRow([1, null, 4, '2026年10月1日', '', '合成制卡人', new Date('2026-10-07T00:00:00Z'),
    '宾客卡+班主任卡', '合成团', '合成领卡人', '', { richText: [
      { text: ' 101女、102男\n' }, { text: '10', font: { strike: true } }, { text: '3', font: { strike: true } },
      { text: '女  10' }, { text: '4', font: { strike: true } }, { text: '  ' },
    ] }]);
  sheet.addRow([2, null, '6', '2026年10月2日', '', '', '2026年10月8日', '访客', '合成团二', '合成领卡人二', '已注销']);
  sheet.getRow(6).values = [3, null, 1, '2026年2月30日', '', '', '2026年10月8日', '宾客卡', '', '合成领卡人三'];

  const { rows, errors } = await parseLedgerWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
  expect(rows).toEqual([
    { rowNumber: 3, hidden: false, data: {
      recipientName: '合成领卡人', teamName: '合成团', issuerName: '合成制卡人', cardCount: 4, headcount: null,
      cardNumbers: [], issuedOn: '2026-10-01', expiresOn: '2026-10-07', purpose: 'GUEST_AND_LEADER',
      remarks: ' 101女、102男\n103女  104  ', returnedCount: 0, needsReview: true,
    }, rooms: [
      { text: '101女', roomNumber: '101', gender: 'FEMALE', strike: 'none' },
      { text: '102男', roomNumber: '102', gender: 'MALE', strike: 'none' },
      { text: '103女', roomNumber: '103', gender: 'FEMALE', strike: 'full' },
      { text: '104', roomNumber: '104', gender: null, strike: 'partial' },
    ] },
    { rowNumber: 4, hidden: false, data: expect.objectContaining({
      cardCount: 6, headcount: null, cardNumbers: [], returnedCount: 6, needsReview: false, teamName: '合成团二',
    }), rooms: [] },
    { rowNumber: 6, hidden: false, data: null, rooms: [] },
  ]);
  expect(errors).toEqual([{ rowNumber: 6, column: '制卡时间', code: 'FIELD_INVALID', message: expect.any(String) }]);
});

it('LED-07 无删除线格式的文本原样保留，不根据字样推断撤房', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow([...LEDGER_HEADERS]);
  sheet.addRow([1, null, 1, '2026年10月1日', '', '', '2026年10月2日', '访客', '', '合成领卡人', '', '101（已撤）']);
  const result = await parseLedgerWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
  expect(result.errors).toEqual([]);
  expect(result.rows[0]).toMatchObject({
    data: { remarks: '101（已撤）' }, rooms: [{ roomNumber: '101（已撤）', strike: 'none' }],
  });
});

it('LED-07 整格删除线撤回纯文本和富文本备注中的所有房号', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow([...LEDGER_HEADERS]);
  const fields = [1, null, 1, '2026年10月1日', '', '', '2026年10月2日', '访客', '', '合成领卡人', ''];
  sheet.addRow([...fields, '101']).getCell(12).font = { strike: true };
  sheet.addRow([...fields, { richText: [{ text: '102男、' }, { text: '103女', font: { strike: false } }] }])
    .getCell(12).font = { strike: true };

  const result = await parseLedgerWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
  expect(result.errors).toEqual([]);
  expect(result.rows.map(row => row.rooms)).toEqual([
    [{ text: '101', roomNumber: '101', gender: null, strike: 'full' }],
    [
      { text: '102男', roomNumber: '102', gender: 'MALE', strike: 'full' },
      { text: '103女', roomNumber: '103', gender: 'FEMALE', strike: 'full' },
    ],
  ]);
});

it('LED-07 识别手动隐藏和筛选区域内隐藏的数据行', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow([...LEDGER_HEADERS]);
  for (const [index, recipient] of ['合成甲', '合成乙'].entries()) {
    sheet.addRow([index + 1, null, 1, '2026年10月1日', '', '', '2026年10月2日', '访客', '', recipient]);
  }
  sheet.getRow(4).hidden = true;
  const parse = async () => parseLedgerWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
  const visibility = [{ rowNumber: 3, hidden: false }, { rowNumber: 4, hidden: true }];
  const manual = await parse();
  expect(manual.errors).toEqual([]);
  expect(manual.rows).toMatchObject(visibility);
  sheet.autoFilter = 'A2:L4';
  const filtered = await parse();
  expect(filtered.errors).toEqual([]);
  expect(filtered.rows).toMatchObject(visibility);
});
