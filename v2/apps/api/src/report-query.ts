import { sql } from 'kysely';
import { businessDateAt, parseBusinessDate, buildDashboardReport, buildUsageReport } from '@hms/domain';
import { DashboardReportResponseSchema, UsageReportResponseSchema, type ReportQuery, type ReportRangeQuery } from '@hms/contracts';
import type { ReservationDatabase } from './reservation-common.js';
import type { InventoryFactsSource } from './inventory-facts.js';
import { loadReportFacts } from './report-facts.js';
import { ApiFailure } from './errors.js';

export function reportDateOffset(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`); value.setUTCDate(value.getUTCDate() + days);
  try { return parseBusinessDate(value.toISOString().slice(0, 10)); } catch { throw new ApiFailure(400, 'VALIDATION_ERROR'); }
}
export async function reportToday(db: ReservationDatabase): Promise<string> {
  return businessDateAt((await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at);
}
export async function dashboardReport(db: ReservationDatabase, facts: InventoryFactsSource, query: ReportQuery) {
  const loaded = await loadReportFacts(db, facts, { ...query, from: query.date, to: reportDateOffset(query.date, 8), stateDate: query.date });
  if (loaded.rooms.length * 10 + (loaded.occupants.length + loaded.stays.length) * 20 > 200000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  const result = buildDashboardReport(loaded, query);
  if (result.details.length > 200000 || result.future.reduce((sum, day) => sum + day.details.length, 0) > 200000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  return DashboardReportResponseSchema.parse(result);
}
export async function usageReport(db: ReservationDatabase, facts: InventoryFactsSource, query: ReportRangeQuery) {
  const loaded = await loadReportFacts(db, facts, { ...query, stateDate: query.from, includeInventory: false });
  const today = businessDateAt(loaded.asOf), stays = new Map(loaded.stays.map(stay => [stay.stayId, stay]));
  const subjects = [...loaded.occupants.map(occupant => ({ stay: stays.get(occupant.stayId), start: occupant.actualCheckInAt, end: occupant.actualCheckOutAt, unused: occupant.releaseKind === 'UNUSED' })),
    ...loaded.stays.filter(stay => stay.mode === 'ROOM_BLOCK').map(stay => ({ stay, start: stay.actualCheckInAt, end: stay.actualCheckOutAt, unused: stay.status === 'UNUSED' }))];
  let maximumDetails = 0;
  for (const subject of subjects) {
    if (!subject.stay || subject.unused || subject.stay.status === 'UNUSED' || !subject.start || (query.source && subject.stay.source !== query.source) || (query.teamCategoryId && subject.stay.teamCategoryId !== query.teamCategoryId)) continue;
    const from = [query.from, businessDateAt(subject.start)].sort().at(-1)!;
    const to = [query.to, today, subject.end ? businessDateAt(subject.end) : today].sort()[0]!;
    maximumDetails += 1 + 2 * Math.max(0, (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
    if (maximumDetails > 200000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  }
  const result = buildUsageReport(loaded, query);
  if (result.details.length > 200000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  return UsageReportResponseSchema.parse(result);
}
