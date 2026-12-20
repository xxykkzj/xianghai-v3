import { sql, type Transaction } from 'kysely';
import type { FastifyRequest } from 'fastify';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { capabilitiesForRoles, DashboardReportResponseSchema, UsageReportResponseSchema, ReportExportResponseSchema,
  ReportOperationReceiptSchema, ReportDashboardMetricSchema, ReportValueSchema, type ReportExportInput, type ReportDetail, type ReportValue } from '@hms/contracts';
import type { Database } from '@hms/db';
import type { Runtime } from './runtime.js';
import type { InventoryFactsSource } from './inventory-facts.js';
import { ApiFailure } from './errors.js';
import { authenticate } from './authentication.js';
import { idempotent } from './mutations.js';
import { asJson } from './inventory-common.js';
import { dashboardReport, usageReport } from './report-query.js';

const operation = 'report.export';
// Old frozen receipts lack pending-today metrics; read their exact shape instead of rebuilding from current facts.
const legacyDashboardSnapshot = DashboardReportResponseSchema.extend({ metrics: z.record(
  ReportDashboardMetricSchema.exclude(['PEOPLE_PENDING_ARRIVAL', 'PEOPLE_PENDING_DEPARTURE']), ReportValueSchema,
) });
const dashboardSnapshot = z.union([DashboardReportResponseSchema, legacyDashboardSnapshot]);
async function authorizeExport(db: Transaction<Database>, request: FastifyRequest) {
  if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
  await db.selectFrom('staff').select('id').where('id', '=', request.actor.id).forUpdate().execute();
  const actor = await authenticate(db, request);
  if (!capabilitiesForRoles(actor.roles).includes('reports.export')) throw new ApiFailure(403, 'FORBIDDEN');
  return actor.id;
}
function storedExport(value: unknown) {
  if (typeof value !== 'object' || value === null || !('receipt' in value) || !('snapshot' in value)) throw new Error('INVALID_REPORT_RECEIPT');
  const receipt = ReportExportResponseSchema.parse(value.receipt);
  const snapshot = receipt.kind === 'DASHBOARD' ? dashboardSnapshot.parse(value.snapshot) : UsageReportResponseSchema.parse(value.snapshot);
  return { receipt, snapshot };
}
export async function createReportExport(runtime: Runtime, facts: InventoryFactsSource, request: FastifyRequest, input: ReportExportInput) {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
  const execute = () => runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db => {
    const actor = await authorizeExport(db, request);
    const outcome = await idempotent(db, actor, operation, key, input, async () => {
      const snapshot = input.kind === 'DASHBOARD' ? await dashboardReport(db, facts, input.query) : await usageReport(db, facts, input.query);
      const receipt = ReportExportResponseSchema.parse({ key, kind: input.kind, generatedAt: snapshot.generatedAt,
        expiresAt: new Date(Date.parse(snapshot.generatedAt) + 24 * 3600000).toISOString(), downloadUrl: `/api/reports/exports/${key}/file` });
      await db.insertInto('audit_event').values({ actor_id: actor, action: operation, entity_type: 'report_export', entity_id: key,
        before_after: asJson({ kind: input.kind, query: input.query, detailCount: snapshot.details.length, generatedAt: receipt.generatedAt, expiresAt: receipt.expiresAt }), request_id: request.id }).execute();
      return { status: 201, body: asJson({ receipt, snapshot }) };
    });
    return { status: outcome.status, body: storedExport(outcome.body).receipt };
  });
  // A concurrent identical request can establish its RR snapshot before the first receipt commits.
  // Retry only this transaction's safe snapshot/receipt race; there is no external I/O in the callback.
  for (let attempt = 0; ; attempt++) {
    try { return await execute(); }
    catch (error) {
      const retryable = typeof error === 'object' && error !== null && 'code' in error
        && (error.code === '40001' || (error.code === '23505' && 'constraint' in error && error.constraint === 'idempotency_pkey'));
      if (!retryable || attempt >= 2) throw error;
    }
  }
}
export async function reportReceipt(runtime: Runtime, request: FastifyRequest, key: string) {
  return runtime.db.transaction().execute(async db => {
    const actor = await authorizeExport(db, request);
    const row = await db.selectFrom('idempotency').select(['response', 'status_code']).where('actor_id', '=', actor).where('operation', '=', operation).where('key', '=', key).executeTakeFirst();
    return ReportOperationReceiptSchema.parse(row ? { state: 'COMPLETED', status: row.status_code, body: storedExport(row.response).receipt } : { state: 'NOT_FOUND' });
  });
}
/** Formula-like input remains literal text even if a later spreadsheet consumer auto-detects formulas. */
function cellText(value: string | null): string {
  if (value === null) return '';
  if (value.length > 32766) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  return /^[\s]*[=+@-]|^[\t\r\n]/u.test(value) ? `'${value}` : value;
}
const labels: Record<string, string> = {
  ROOMS_TOTAL: '客房总数', ROOMS_IN_HOUSE: '在住房间', ROOMS_AVAILABLE: '可用房间', ROOMS_HELD: '预留房间',
  ROOMS_NEEDS_CLEANING: '待清扫房间', ROOMS_CLOSED: '停用或维修房间', ROOMS_MAINTENANCE: '维修房间', ROOMS_NEEDS_VERIFICATION: '待核对房间',
  BEDS_TOTAL: '床位总数', BEDS_AVAILABLE: '可用床位', BEDS_OCCUPIED: '实际使用床位', PEOPLE_CURRENT: '实际在住人数',
  PEOPLE_ARRIVING: '当日已到店人数', PEOPLE_PENDING_ARRIVAL: '待到人数', PEOPLE_DEPARTING: '当日已离店人数', PEOPLE_PENDING_DEPARTURE: '应离未离人数', PEOPLE_TONIGHT: '当晚计划住宿人数', PEOPLE_OVERDUE: '逾期未退人数',
  PEOPLE_FUTURE: '后七天计划住宿人数（去重）', PERSON_VISITS: '人次', PERSON_NIGHTS: '人晚', ROOM_NIGHTS: '房晚',
};
function metricLabel(metric: string, planned: boolean) {
  const prediction: Record<string, string> = { PEOPLE_CURRENT: '计划在住人数', BEDS_OCCUPIED: '计划使用床位', PEOPLE_ARRIVING: '计划到达人数', PEOPLE_DEPARTING: '计划离开人数', ROOMS_IN_HOUSE: '计划在住房间' };
  return (planned ? prediction[metric] : undefined) ?? labels[metric] ?? metric;
}
function valueRow(metric: string, value: ReportValue, group = '全部', planned = false) {
  return [cellText(group), metricLabel(metric, planned), value.value === null ? '未登记' : value.value, value.knownValue, value.unknownCount, cellText(value.unknownReasons.join('；'))];
}
const sourceLabels: Record<NonNullable<ReportDetail['source']>, string> = {
  DINGTALK: '钉钉审批', FRONT_DESK: '前台预约', WALK_IN: '现场入住', TEAM: '团队',
};
function detailRow(row: ReportDetail, planned = false, label = metricLabel(row.metric, planned)) {
  return [label, row.amount === null ? '未登记' : row.amount, cellText(row.unknownReason), row.businessDate ?? '',
    row.personId ?? '', row.reservationId ?? '', cellText(row.reservationReference), row.roomId, cellText(row.roomNumber),
    cellText(row.stayIds.join('、')), cellText(row.occupantIds.join('、')), row.source === null ? '' : sourceLabels[row.source], row.teamCategoryId ?? '', cellText(row.teamCategoryNameSnapshot), cellText(row.key),...(row.reservationLinks?[cellText(row.reservationLinks.map(link=>link.id).join('、')),cellText(row.reservationLinks.map(link=>link.reference).join('、'))]:[])];
}
export async function downloadReportExport(runtime: Runtime, request: FastifyRequest, key: string) {
  const stored = await runtime.db.transaction().execute(async db => {
    const actor = await authorizeExport(db, request);
    const row = await db.selectFrom('idempotency').select('response').where('actor_id', '=', actor).where('operation', '=', operation).where('key', '=', key).executeTakeFirst();
    if (!row) throw new ApiFailure(404, 'NOT_FOUND');
    const result = storedExport(row.response);
    const now = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
    if (Date.parse(result.receipt.expiresAt) <= now.getTime()) throw new ApiFailure(410, 'REPORT_EXPORT_EXPIRED');
    return result;
  });
  const buffer = await renderReportWorkbook(stored);
  // Rendering may take time. Recheck current authority and expiry before releasing the artifact.
  await runtime.db.transaction().execute(async db => {
    const actor = await authorizeExport(db, request);
    const now = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
    if (Date.parse(stored.receipt.expiresAt) <= now.getTime()) throw new ApiFailure(410, 'REPORT_EXPORT_EXPIRED');
    await db.insertInto('audit_event').values({ actor_id: actor, action: 'report.export.downloaded', entity_type: 'report_export', entity_id: key,
      before_after: { kind: stored.receipt.kind, detailCount: stored.snapshot.details.length, generatedAt: stored.receipt.generatedAt }, request_id: request.id }).execute();
  });
  return { buffer, filename: `hms-report-${stored.receipt.kind.toLowerCase()}-${key}.xlsx` };
}
export async function renderReportWorkbook(stored: ReturnType<typeof storedExport>): Promise<Buffer> {
  const planned = 'temporalBasis' in stored.snapshot && stored.snapshot.temporalBasis === 'PLANNED';
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '香海禅寺客房系统 v2'; workbook.created = new Date(stored.receipt.generatedAt); workbook.modified = workbook.created;
  const summary = workbook.addWorksheet('汇总');
  summary.addRow(['分组', '指标', '值', '已知小计', '未登记范围数', '未登记原因']);
  for (const [metric, value] of Object.entries(stored.snapshot.metrics)) {
    if (metric.startsWith('PEOPLE_PENDING_') && (!('temporalBasis' in stored.snapshot) || stored.snapshot.temporalBasis !== 'ACTUAL_NOW')) continue;
    summary.addRow(valueRow(metric, value, '全部', planned));
  }
  if ('unallocatedPendingArrivals' in stored.snapshot&&stored.snapshot.unallocatedPendingArrivals&&stored.snapshot.temporalBasis==='ACTUAL_NOW'&&stored.snapshot.query.buildingId)summary.addRow(valueRow('PEOPLE_PENDING_ARRIVAL',stored.snapshot.unallocatedPendingArrivals,'全院仅待分房，未计入本楼'));
  if ('groups' in stored.snapshot && stored.snapshot.query.groupBy !== 'NONE') for (const group of stored.snapshot.groups) for (const [metric, value] of Object.entries(group.metrics)) summary.addRow(valueRow(metric, value, group.label));
  if ('future' in stored.snapshot) for (const future of stored.snapshot.future) summary.addRow(valueRow('PEOPLE_TONIGHT', future.people, future.date));
  const detail = workbook.addWorksheet('核对明细');
  const detailHeaders = ['指标', '数量', '未登记原因', '业务日', '客档ID', '订单ID', '订单号', '房间ID', '房号', '住宿段ID', '入住人员记录ID', '来源', '团队类别ID', '团队类别历史名称', '核对键'];
  if(stored.snapshot.details.some(row=>row.reservationLinks!==undefined))detailHeaders.push('全部关联订单ID','全部关联订单号');
  detail.addRow(detailHeaders);
  stored.snapshot.details.forEach(row => detail.addRow(detailRow(row, planned)));
  if ('roomOccupancy' in stored.snapshot) {
    const occupancy = stored.snapshot.roomOccupancy, sheet = workbook.addWorksheet('房间入住率');
    sheet.addRow(['已占用房间', '客房总数', '房间入住率', '说明', '核对键']);
    sheet.addRow([occupancy.occupiedRooms, occupancy.totalRooms, occupancy.ratio ?? '未登记', occupancy.ratio === null ? '没有客房，无法计算房间入住率。' : stored.snapshot.temporalBasis === 'PLANNED' ? '有效计划的房间占用比例，非未来实际入住。' : '实际占用房间数除以客房总数；未知人数不影响房间口径。', cellText(occupancy.detailKeys[0] ?? '')]);
    occupancy.detailKeys.slice(1).forEach(key => sheet.addRow(['', '', '', '', cellText(key)]));
    if (occupancy.ratio !== null) sheet.getCell('C2').numFmt = '0.00%';
  }
  if ('future' in stored.snapshot) {
    const future = workbook.addWorksheet('未来逐日明细'); future.addRow(detailHeaders);
    stored.snapshot.future.forEach(day => day.details.forEach(row => future.addRow(detailRow(row, true, '当日计划住宿人数'))));
  }
  if ('groups' in stored.snapshot) {
    const groups = workbook.addWorksheet('分组核对'); groups.addRow(['分组键', '分组名称', '明细核对键']);
    stored.snapshot.groups.forEach(group => group.detailKeys.forEach(key => groups.addRow([cellText(group.key), cellText(group.label), cellText(key)])));
  }
  const information = workbook.addWorksheet('口径');
  information.addRows([
    ['生成时间', stored.receipt.generatedAt], ['有效至', stored.receipt.expiresAt], ['报表', stored.receipt.kind],
    ['查询条件', JSON.stringify(stored.snapshot.query)],
    ['时间口径', 'temporalBasis' in stored.snapshot ? ({ ACTUAL_NOW: '当前实际时点（北京时间）', ACTUAL_DAY_END: '历史业务日日末实际', PLANNED: '未来有效计划预测（不是实际入住）' })[stored.snapshot.temporalBasis] : '已经发生的实际住宿；未退仅累计至服务器当前北京日期'],
    ['实际与计划', '实际人数按客档ID去重；当晚和后七天住宿人数按当前保存的计划预测，不代表实际入住或当时的历史预测记录。'],
    ['工作台到离', 'PEOPLE_PENDING_ARRIVAL' in stored.snapshot.metrics
      ? '已到店、已离店只计所选日期已实际办理的人，尚待办理的人不计入这两个数字。仅查看当天时另列待到（计划当天入住、尚未实际入住）及应离未离（已实际入住、计划当天离店、尚未退房），分别按客档去重；全院待到包含待分房有效预约，具体楼栋不含待分房。同人跨订单保留全部安全订单关联，已到与待到并非跨订单互斥总和。按房及无登记预约保留未登记。历史只计已办理，未来按有效计划统计。'
      : '当天和历史查询的已到店、已离店，只计所选日期已实际办理的人，尚待办理的人不计入这两个数字；未来查询的计划到达、计划离开按所选日期的有效住宿计划统计。'],
    ['计划住宿人数', '当晚为统计日期当晚；后七天为统计日期之后七天。后七天总数统计期间内有住宿计划的人，按客档跨七天去重，不是预计新到达人数；每日计划住宿人数按各日分别去重，七天总数不等于逐日人数相加。'],
    ['未知数字', '团队按房和无登记预约的人数与实际使用床位未登记，名单与预留床位不用于推算。'],
    ['住宿夜', '人晚按客档和北京时间住宿夜去重；房晚按物理房间和住宿夜去重。实际离开当天、零晚和未使用不计晚数。'],
  ]);
  for (const sheet of workbook.worksheets) { sheet.getRow(1).font = { bold: true }; sheet.views = [{ state: 'frozen', ySplit: 1 }]; }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
