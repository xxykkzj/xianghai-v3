import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { buildDashboardReport, buildUsageReport, type ReportFacts } from '@hms/domain';
import { ReportExportResponseSchema, type ReportDetail } from '@hms/contracts';
import { renderReportWorkbook } from './report-export.js';

it('RPT-03 PPL-04: actual XLSX cells neutralize formulas behind whitespace, tabs and line breaks while ordinary text remains unchanged', async () => {
  const snapshot = buildDashboardReport({ asOf: '2026-01-01T00:00:00Z', rooms: [], stays: [], occupants: [] }, { date: '2026-01-01' });
  const sources = [{ key: 'DINGTALK', label: '钉钉审批' }, { key: 'FRONT_DESK', label: '前台预约' }, { key: 'WALK_IN', label: '现场入住' }, { key: 'TEAM', label: '团队' }] as const;
  const inputs = ['=SUM(1,2)', ' =SUM(1,2)', '\t=SUM(1,2)', '\r=SUM(1,2)', '\n=SUM(1,2)', '\tordinary', 'synthetic ordinary', '合成普通文字'];
  snapshot.details = inputs.map((text, index): ReportDetail => ({ key: `safe-${index}`, metric: 'ROOMS_TOTAL', amount: 1, unknownReason: null, businessDate: '2026-01-01', personId: null,
    reservationId: null, reservationReference: text, roomId: randomUUID(), roomNumber: text, stayIds: [], occupantIds: [], source: sources[index % sources.length]!.key, teamCategoryId: null, teamCategoryNameSnapshot: text }));
  const key = randomUUID();
  const receipt = ReportExportResponseSchema.parse({ key, kind: 'DASHBOARD', generatedAt: snapshot.generatedAt, expiresAt: '2026-01-02T00:00:00Z', downloadUrl: `/api/reports/exports/${key}/file` });
  const buffer = await renderReportWorkbook({ receipt, snapshot });
  const parsed = new ExcelJS.Workbook(); await parsed.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  for (const [index, original] of inputs.entries()) {
    // XML normalizes a literal carriage return to LF; the apostrophe and text cell must survive.
    expect(parsed.getWorksheet('核对明细')!.getRow(index + 2).getCell(12).value).toBe(sources[index % sources.length]!.label);
    const normalized = original.replace(/\r/gu, '\n');
    const expected = index < 6 ? `'${normalized}` : normalized;
    for (const column of [7, 9, 14]) {
      const cell = parsed.getWorksheet('核对明细')!.getRow(index + 2).getCell(column);
      expect(cell.type).toBe(ExcelJS.ValueType.String); expect(cell.value).toBe(expected);
    }
  }
});

it('RPT-01 RPT-03: future XLSX explicitly labels planned occupancy and time basis rather than asserting actual attendance', async () => {
  const snapshot = buildDashboardReport({ asOf: '2026-01-01T00:00:00Z', rooms: [], stays: [], occupants: [] }, { date: '2026-01-03' });
  const key = randomUUID();
  const receipt = ReportExportResponseSchema.parse({ key, kind: 'DASHBOARD', generatedAt: snapshot.generatedAt, expiresAt: '2026-01-02T00:00:00Z', downloadUrl: `/api/reports/exports/${key}/file` });
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await renderReportWorkbook({ receipt, snapshot }) as unknown as ExcelJS.Buffer);
  const summary = JSON.stringify(workbook.getWorksheet('汇总')!.getSheetValues());
  expect(summary).toContain('计划在住人数'); expect(summary).not.toContain('实际在住人数'); expect(summary).not.toContain('实际使用床位');
  expect(summary).toContain('计划到达人数'); expect(summary).toContain('计划离开人数');
  expect(summary).not.toContain('当日已到店人数'); expect(summary).not.toContain('当日已离店人数');
  expect(summary).toContain('当晚计划住宿人数'); expect(summary).toContain('后七天计划住宿人数（去重）');
  const basis = JSON.stringify(workbook.getWorksheet('口径')!.getSheetValues());
  expect(basis).toContain('统计日期之后七天'); expect(basis).toContain('按客档跨七天去重');
  expect(basis).toContain('不是预计新到达人数'); expect(basis).toContain('每日计划住宿人数按各日分别去重');
  expect(JSON.stringify(workbook.getWorksheet('口径')!.getSheetValues())).toContain('未来有效计划预测');
});


it.each(['NONE', 'SOURCE'] as const)('RPT-02 RPT-03: usage XLSX %s writes each global metric once and includes only requested group rows', async (groupBy) => {
  const roomId = randomUUID(), stayId = randomUUID(), during = { from: '2026-01-01', to: '2026-01-03' };
  const facts: ReportFacts = {
    asOf: '2026-01-03T08:00:00Z',
    rooms: [{ id: roomId, number: 'SYNTH-101', buildingId: randomUUID(), floorId: randomUUID(), kind: 'GUEST', bedCount: 2, archived: false,
      facts: { kind: 'GUEST', bedCount: 2, closures: [], occupancies: [], reservations: [], cleaning: [], verificationReasons: [] } }],
    stays: [{ stayId, reservationId: randomUUID(), reservationReference: 'SYNTH-REPORT-USAGE', source: 'FRONT_DESK', mode: 'PERSON',
      teamCategoryId: null, teamCategoryNameSnapshot: null, roomId, roomNumber: 'SYNTH-101', exclusive: false, active: false, status: 'CHECKED_OUT', during,
      actualCheckInAt: '2026-01-01T02:00:00Z', actualCheckOutAt: '2026-01-03T02:00:00Z', capacityRetained: false, previousStayId: null }],
    occupants: [0, 1].map(() => ({ id: randomUUID(), stayId, memberId: randomUUID(), personId: randomUUID(), bedId: randomUUID(), during,
      actualCheckInAt: '2026-01-01T02:00:00Z', actualCheckOutAt: '2026-01-03T02:00:00Z', active: false, releaseKind: 'CHECKED_OUT', previousOccupantId: null })),
  };
  const snapshot = buildUsageReport(facts, { ...during, groupBy });
  const key = randomUUID(), receipt = ReportExportResponseSchema.parse({ key, kind: 'USAGE', generatedAt: snapshot.generatedAt,
    expiresAt: '2026-01-04T08:00:00Z', downloadUrl: `/api/reports/exports/${key}/file` });
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await renderReportWorkbook({ receipt, snapshot }) as unknown as ExcelJS.Buffer);
  const summary = workbook.getWorksheet('汇总')!;
  const rows = Array.from({ length: summary.rowCount - 1 }, (_, index) => summary.getRow(index + 2));
  for (const [label, amount] of [['人次', 2], ['人晚', 4], ['房晚', 2]] as const) {
    const metricRows = rows.filter(row => row.getCell(2).value === label);
    expect(metricRows, label).toHaveLength(groupBy === 'NONE' ? 1 : 2);
    expect(metricRows.filter(row => row.getCell(1).value === '全部'), label).toHaveLength(1);
    for (const row of metricRows) {
      expect(row.getCell(3).type).toBe(ExcelJS.ValueType.Number); expect(row.getCell(3).value).toBe(amount);
    }
  }
  expect(summary.rowCount).toBe(groupBy === 'NONE' ? 4 : 7);
});


it('RPT-03 OPS-01: real XLSX preserves a system UUID whose final group contains a phone-shaped substring', async () => {
  const id = '20fdf2fd-1067-48fc-bf72-b19663169562', reference = `XH-${id}`;
  const snapshot = buildDashboardReport({ asOf: '2026-01-01T00:00:00Z', rooms: [], stays: [], occupants: [] }, { date: '2026-01-01' });
  snapshot.details = [{ key: `person:${id}`, metric: 'PEOPLE_CURRENT', amount: 1, unknownReason: null, businessDate: '2026-01-01',
    personId: id, reservationId: id, reservationReference: reference, roomId: id, roomNumber: '合成101', stayIds: [id], occupantIds: [id],
    source: 'FRONT_DESK', teamCategoryId: null, teamCategoryNameSnapshot: null }];
  const receipt = ReportExportResponseSchema.parse({ key: id, kind: 'DASHBOARD', generatedAt: snapshot.generatedAt,
    expiresAt: '2026-01-02T00:00:00Z', downloadUrl: `/api/reports/exports/${id}/file` });
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await renderReportWorkbook({ receipt, snapshot }) as unknown as ExcelJS.Buffer);
  const row = workbook.getWorksheet('核对明细')!.getRow(2);
  for (const column of [5, 6, 8, 10, 11]) expect(row.getCell(column).value).toBe(id);
  expect(row.getCell(7).value).toBe(reference);
  expect(row.getCell(15).value).toBe(`person:${id}`);
});


it.each(['2026-01-01', '2025-12-31'])('RPT-01 RPT-03 S1: XLSX %s marks actual completed arrivals and departures and preserves its snapshot', async (date) => {
  const snapshot = buildDashboardReport({ asOf: '2026-01-01T00:00:00Z', rooms: [], stays: [], occupants: [] }, { date });
  const before = JSON.stringify(snapshot), key = randomUUID();
  const receipt = ReportExportResponseSchema.parse({ key, kind: 'DASHBOARD', generatedAt: snapshot.generatedAt, expiresAt: '2026-01-02T00:00:00Z', downloadUrl: `/api/reports/exports/${key}/file` });
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await renderReportWorkbook({ receipt, snapshot }) as unknown as ExcelJS.Buffer);
  const summary = workbook.getWorksheet('汇总')!;
  const rows = Array.from({ length: summary.rowCount - 1 }, (_, index) => summary.getRow(index + 2));
  for (const label of ['当日已到店人数', '当日已离店人数']) {
    const selected = rows.filter(row => row.getCell(2).value === label);
    expect(selected).toHaveLength(1); expect(selected[0]!.getCell(3).value).toBe(0);
  }
  expect(JSON.stringify(summary.getSheetValues())).not.toContain('计划到达人数');
  expect(JSON.stringify(summary.getSheetValues())).not.toContain('计划离开人数');
  const basis = JSON.stringify(workbook.getWorksheet('口径')!.getSheetValues());
  expect(basis).toContain('已实际办理'); expect(basis).toContain('尚待办理的人不计入');
  expect(basis).toContain('当晚为统计日期当晚');
  expect(JSON.stringify(snapshot)).toBe(before);
});


it('RPT-01 RPT-03 S1: daily XLSX rows label each lodging day separately from the seven-day deduplicated total', async () => {
  const roomId = randomUUID(), stayId = randomUUID(), personId = randomUUID(), during = { from: '2026-01-01', to: '2026-01-04' };
  const facts: ReportFacts = {
    asOf: '2026-01-01T00:00:00Z',
    rooms: [{ id: roomId, number: 'SYNTH-DAILY', buildingId: randomUUID(), floorId: randomUUID(), kind: 'GUEST', bedCount: 1, archived: false,
      facts: { kind: 'GUEST', bedCount: 1, closures: [], occupancies: [], reservations: [], cleaning: [], verificationReasons: [] } }],
    stays: [{ stayId, reservationId: randomUUID(), reservationReference: 'SYNTH-DAILY-PLAN', source: 'FRONT_DESK', mode: 'PERSON',
      teamCategoryId: null, teamCategoryNameSnapshot: null, roomId, roomNumber: 'SYNTH-DAILY', exclusive: false, active: true, status: 'RESERVED', during,
      actualCheckInAt: null, actualCheckOutAt: null, capacityRetained: false, previousStayId: null }],
    occupants: [{ id: randomUUID(), stayId, memberId: randomUUID(), personId, bedId: randomUUID(), during,
      actualCheckInAt: null, actualCheckOutAt: null, active: true, releaseKind: null, previousOccupantId: null }],
  };
  const snapshot = buildDashboardReport(facts, { date: '2026-01-01' }), before = JSON.stringify(snapshot), key = randomUUID();
  expect(snapshot.metrics.PEOPLE_FUTURE.value).toBe(1);
  const dayRows = snapshot.future.flatMap(day => day.details);
  expect(dayRows.map(row => row.businessDate)).toEqual(['2026-01-02', '2026-01-03']);
  expect(dayRows.every(row => row.metric === 'PEOPLE_FUTURE')).toBe(true);
  const receipt = ReportExportResponseSchema.parse({ key, kind: 'DASHBOARD', generatedAt: snapshot.generatedAt,
    expiresAt: '2026-01-02T00:00:00Z', downloadUrl: `/api/reports/exports/${key}/file` });
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await renderReportWorkbook({ receipt, snapshot }) as unknown as ExcelJS.Buffer);
  const summary = workbook.getWorksheet('汇总')!;
  const totals = Array.from({ length: summary.rowCount - 1 }, (_, index) => summary.getRow(index + 2)).filter(row => row.getCell(2).value === '后七天计划住宿人数（去重）');
  expect(totals).toHaveLength(1); expect(totals[0]!.getCell(3).value).toBe(1);
  const daily = workbook.getWorksheet('未来逐日明细')!;
  expect(daily.rowCount).toBe(3);
  for (const [index, source] of dayRows.entries()) {
    const row = daily.getRow(index + 2);
    expect(row.getCell(1).value).toBe('当日计划住宿人数');
    expect(row.getCell(2).value).toBe(1);
    expect(row.getCell(4).value).toBe(source.businessDate);
    expect(row.getCell(5).value).toBe(personId);
    expect(row.getCell(15).value).toBe(source.key);
  }
  expect(JSON.stringify(snapshot)).toBe(before);
});
