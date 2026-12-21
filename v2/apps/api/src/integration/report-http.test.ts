import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import type { z } from 'zod';
import { sql } from 'kysely';
import { DashboardReportResponseSchema, UsageReportResponseSchema, ReservationResponseSchema, ReportExportResponseSchema, SessionResponseSchema } from '@hms/contracts';
import { teamFixture, type Identity } from './team-test-fixtures.js';

let fixture: Awaited<ReturnType<typeof teamFixture>>;
let scenario: Awaited<ReturnType<typeof createScenario>>;
beforeAll(async () => { fixture = await teamFixture(); scenario = await createScenario(); });
afterAll(async () => { await fixture?.app.close(); });

it('RPT-01 INV-L: the real report endpoint permits front desk and rejects anonymous and housekeeping audiences', async () => {
  expect((await fixture.app.app.inject('/api/reports/dashboard')).statusCode).toBe(401);
  expect((await fixture.read('/reports/dashboard', fixture.cleaner)).statusCode).toBe(403);
  expect((await fixture.read('/reports/dashboard')).statusCode).toBe(200);
});

const during = { from: '2025-01-02', to: '2025-01-05' };
async function createScenario() {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), category = randomUUID();
  const rooms: { id: string; beds: number; number: string }[] = [];
  await fixture.app.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: `合成报表楼${syntheticLabel(building)}`, key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成报表层' }).execute();
    await db.insertInto('room_type').values({ id: type, name: `合成报表房型${syntheticLabel(type)}`, gender_policy: 'ANY', default_bed_count: 4 }).execute();
    await db.insertInto('team_category').values({ id: category, name: `合成报表类别${category}` }).execute();
    for (const [index, count] of [3, 4, 2, 1, 1, 2, 2, 0].entries()) {
      const id = randomUUID(), number = index === 0 ? '=SUM(1,2)' : `报表${index + 1}`;
      await db.insertInto('room').values({ id, building_id: building, floor_id: floor, room_type_id: count ? type : null, number, kind: count ? 'GUEST' : 'UTILITY' }).execute();
      if (count) await db.insertInto('bed').values(Array.from({ length: count }, (_, i) => ({ id: randomUUID(), room_id: id, label: `合成床${i + 1}` }))).execute();
      rooms.push({ id, beds: count, number });
    }
  });
  async function order(index: number, count: number, mode: 'PERSON' | 'ROOM_BLOCK', source: 'FRONT_DESK' | 'TEAM' = 'FRONT_DESK', period = during) {
    const reservation = await fixture.create({ source, mode, during: period, contact: null, referrer: null, remarks: '',
      ...(source === 'TEAM' ? { team: { name: '合成统计团队', categoryId: category } } : {}),
      members: Array.from({ length: count }, () => ({ id: randomUUID(), personId: null, name: '合成同名客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })),
    });
    const response = await fixture.write(`/reservations/${reservation.id}/allocation/commit`, { expectedVersion: reservation.version,
      placements: [{ clientId: randomUUID(), mode, roomId: rooms[index]!.id, roomVersion: 1, during: period,
        allocationMode: mode === 'ROOM_BLOCK' ? 'EXCLUSIVE' : 'SHARED', ...(mode === 'ROOM_BLOCK' ? { gender: 'MALE' } : { memberIds: reservation.members.map(m => m.id) }) }],
    });
    expect(response.statusCode, response.body).toBe(200);
    return ReservationResponseSchema.parse(response.json()).reservation;
  }
  async function action(reservation: z.infer<typeof ReservationResponseSchema>['reservation'], name: 'check-in' | 'check-out', occurredAt: string) {
    const stay = reservation.stays[0]!;
    const response = await fixture.write(`/reservations/${reservation.id}/stays/${name}`, { expectedVersion: reservation.version,
      selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version, ...(name === 'check-out' ? { capacityDisposition: 'RELEASE', returnCardIds: [] } : {}) }],
      occurrence: { kind: 'BACKFILL', occurredAt, reason: '合成报表历史核验' },
    });
    expect(response.statusCode, response.body).toBe(200);
    return ReservationResponseSchema.parse(response.json()).reservation;
  }
  const known = await action(await order(0, 2, 'PERSON'), 'check-in', '2025-01-02T02:00:00Z');
  const unknown = await action(await order(1, 24, 'ROOM_BLOCK', 'TEAM'), 'check-in', '2025-01-02T03:00:00Z');
  const reserved = await order(2, 1, 'PERSON', 'FRONT_DESK', { from: '2025-01-04', to: '2025-01-06' });
  const unusedIn = await action(await order(3, 1, 'PERSON'), 'check-in', '2025-01-02T02:00:00Z');
  const unusedOut = await action(unusedIn, 'check-out', '2025-01-03T02:00:00Z');
  const unused = await fixture.write(`/reservations/${unusedOut.id}/stays/${unusedOut.stays[0]!.id}/unused`, { expectedVersion: unusedOut.version, expectedStayVersion: unusedOut.stays[0]!.version,
    reason: '合成未实际使用更正', occurrence: { kind: 'BACKFILL', occurredAt: '2025-01-03T03:00:00Z', reason: '合成报表历史核验' } });
  expect(unused.statusCode, unused.body).toBe(200);
  const zero = await action(await action(await order(4, 1, 'PERSON'), 'check-in', '2025-01-03T01:00:00Z'), 'check-out', '2025-01-03T02:00:00Z');
  await fixture.app.runtime.db.insertInto('room_closure').values({ id: randomUUID(), room_id: rooms[5]!.id, during: '[2025-01-01,2025-01-06)', type: 'MAINTENANCE', reason: '合成维修停用' }).execute();
  return { building, floor, category, rooms, known, unknown, reserved, zero, unusedId: unusedOut.id, action };
}
function dashboardUrl() { return `/reports/dashboard?date=2025-01-03&buildingId=${scenario.building}`; }
function usageUrl(group = 'NONE') { return `/reports/usage?from=2025-01-01&to=2025-01-04&groupBy=${group}&buildingId=${scenario.building}`; }

it('RPT-01 RPT-02 INV-J: real allocated and arrived facts produce known subtotals, unknown ROOM_BLOCK counts, shared room states, and exact drill-through', async () => {
  const response = await fixture.read(dashboardUrl()); expect(response.statusCode, response.body).toBe(200);
  const report = DashboardReportResponseSchema.parse(response.json());
  expect(report.metrics.ROOMS_TOTAL.value).toBe(7);
  expect(report.metrics.ROOMS_IN_HOUSE.value).toBe(2);
  expect(report.metrics.ROOMS_HELD.value).toBe(1);
  expect(report.metrics.ROOMS_NEEDS_CLEANING.value).toBe(2);
  expect(report.metrics.ROOMS_CLOSED.value).toBe(1);
  expect(report.metrics.ROOMS_AVAILABLE.value).toBe(1);
  expect(report.metrics.BEDS_TOTAL.value).toBe(15);
  expect(report.metrics.PEOPLE_CURRENT).toMatchObject({ value: null, knownValue: 2, unknownCount: 1 });
  expect(report.metrics.BEDS_OCCUPIED).toMatchObject({ value: null, knownValue: 2, unknownCount: 1 });
  expect(new Set(report.details.filter(row => row.metric === 'PEOPLE_CURRENT' && row.personId).map(row => row.personId)).size).toBe(2);
  expect(scenario.unknown.members).toHaveLength(24);
  expect(await fixture.app.runtime.db.selectFrom('person_hold').innerJoin('room_stay_occupant as o', 'o.id', 'person_hold.occupant_id').select('person_hold.id').where('o.reservation_id', '=', scenario.unknown.id).execute()).toHaveLength(0);
  for (const [metric, value] of Object.entries(report.metrics)) {
    const details = report.details.filter(row => row.metric === metric);
    expect(details.reduce((sum, row) => sum + (row.amount ?? 0), 0), metric).toBe(value.knownValue);
    expect(details.filter(row => row.amount === null).length, metric).toBe(value.unknownCount);
  }
  expect(response.body).not.toContain('合成同名客');
});

it('RPT-04 INV-D INV-J: actual nights, zero-night visits and UNUSED corrections reconcile by source and immutable category snapshot', async () => {
  const response = await fixture.read(usageUrl('SOURCE')); expect(response.statusCode, response.body).toBe(200);
  const report = UsageReportResponseSchema.parse(response.json());
  expect(report.metrics.PERSON_VISITS).toMatchObject({ value: null, knownValue: 3, unknownCount: 1 });
  expect(report.metrics.PERSON_NIGHTS).toMatchObject({ value: null, knownValue: 4, unknownCount: 2 });
  expect(report.metrics.ROOM_NIGHTS.value).toBe(4);
  expect(report.details.some(row => row.reservationId === scenario.unusedId)).toBe(false);
  expect(report.details.filter(row => row.reservationId === scenario.zero.id && row.metric === 'PERSON_NIGHTS')).toHaveLength(0);
  for (const metric of ['PERSON_VISITS', 'PERSON_NIGHTS', 'ROOM_NIGHTS'] as const) expect(report.groups.reduce((sum, group) => sum + group.metrics[metric].knownValue, 0)).toBe(report.metrics[metric].knownValue);
  const prior = scenario.unknown.team!.categoryNameSnapshot;
  await fixture.app.runtime.db.updateTable('team_category').set({ name: `更名后${scenario.category}`, archived_at: new Date() }).where('id', '=', scenario.category).execute();
  const grouped = UsageReportResponseSchema.parse((await fixture.read(usageUrl('TEAM_CATEGORY'))).json());
  expect(grouped.groups.some(group => group.label === prior)).toBe(true);
  expect(JSON.stringify(grouped)).not.toContain(`更名后${scenario.category}`);
  const filtered = UsageReportResponseSchema.parse((await fixture.read(`${usageUrl()}&source=TEAM`)).json());
  expect(filtered.metrics.ROOM_NIGHTS.value).toBe(2);
  expect(filtered.metrics.PERSON_VISITS).toMatchObject({ value: null, knownValue: 0, unknownCount: 1 });
});

it('RPT-03 PPL-04 INV-G: concurrent export retries freeze one safe snapshot and real XLSX preserves unknown reasons and neutralizes formulas', async () => {
  const key = randomUUID(), input = { kind: 'DASHBOARD', query: { date: '2025-01-03', buildingId: scenario.building } };
  const replies = await Promise.all(Array.from({ length: 3 }, () => fixture.write('/reports/exports', input, fixture.admin, 'POST', key)));
  expect(replies.map(reply => reply.statusCode)).toEqual([201, 201, 201]);
  const receipt = ReportExportResponseSchema.parse(replies[0]!.json());
  expect(replies.every(reply => JSON.stringify(reply.json()) === JSON.stringify(receipt))).toBe(true);
  expect(await fixture.app.runtime.db.selectFrom('audit_event').select('id').where('action', '=', 'report.export').where('entity_id', '=', key).execute()).toHaveLength(1);
  const audit = await fixture.read(`/audit/report_export/${key}`, fixture.admin); expect(audit.statusCode).toBe(200); expect(audit.body).toContain('report.export');
  expect((await fixture.read(`/audit/report_export/${key}`, fixture.front)).statusCode).toBe(403);
  const recovery = await fixture.read(`/reports/operations/${key}`, fixture.admin); expect(recovery.json()).toEqual({ state: 'COMPLETED', status: 201, body: receipt });
  expect((await fixture.write('/reports/exports', { ...input, query: { ...input.query, date: '2025-01-04' } }, fixture.admin, 'POST', key)).statusCode).toBe(409);
  await fixture.app.runtime.db.updateTable('room').set({ number: '合成快照之后房号' }).where('id', '=', scenario.rooms[0]!.id).execute();
  expect((await fixture.read(dashboardUrl())).body).toContain('合成快照之后房号');
  const file = await fixture.app.app.inject({ url: receipt.downloadUrl, headers: { cookie: fixture.admin.cookie } });
  await fixture.app.runtime.db.updateTable('room').set({ number: '=SUM(1,2)' }).where('id', '=', scenario.rooms[0]!.id).execute();
  expect(file.statusCode).toBe(200); expect(file.headers['content-type']).toContain('spreadsheetml.sheet');
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
  const rows = workbook.getWorksheet('汇总')!.getSheetValues().flatMap(value => Array.isArray(value) ? [value] : []);
  expect(rows.find(row => row[2] === '实际在住人数')?.slice(2, 7)).toEqual(['实际在住人数', '未登记', 2, 1, expect.stringContaining('未登记')]);
  const details = workbook.getWorksheet('核对明细')!;
  expect(JSON.stringify(details.getSheetValues())).toContain("'=SUM(1,2)");
  expect(JSON.stringify(workbook.model)).not.toContain('合成同名客');
  details.eachRow(row => row.eachCell(cell => expect(cell.type).not.toBe(ExcelJS.ValueType.Formula)));
  const stored = await fixture.app.runtime.db.selectFrom('idempotency').select('response').where('operation', '=', 'report.export').where('key', '=', key).executeTakeFirstOrThrow();
  expect(JSON.stringify(stored.response)).not.toContain('合成同名客');
});

async function withExportActor(work: (owner: Identity, id: string) => Promise<void>) {
  const id = '00000000-0000-4000-8000-000000000004';
  const prior = await fixture.app.runtime.db.selectFrom('staff').select('status').where('id', '=', id).executeTakeFirstOrThrow();
  const roles = await fixture.app.runtime.db.selectFrom('staff_role').select('role').where('staff_id', '=', id).orderBy('role').execute();
  try {
    const granted = await fixture.write('/staff/' + id + '/access', { enabled: true, roles: ['ADMIN'] }, fixture.admin, 'PUT'); expect(granted.statusCode, granted.body).toBe(200);
    await work(await fixture.login(id), id);
  } finally {
    const restored = await fixture.write('/staff/' + id + '/access', { enabled: prior.status === 'ACTIVE', roles: roles.map(row => row.role) }, fixture.admin, 'PUT'); expect(restored.statusCode, restored.body).toBe(200);
  }
}
it('PPL-04 INV-L IAM-04: exports remain actor-owned across relogin and recheck revocation, expiry and request validation', async () => withExportActor(async (owner, id) => {
  const key = randomUUID(), input = { kind: 'USAGE', query: { from: '2025-01-01', to: '2025-01-04', groupBy: 'NONE', buildingId: scenario.building } };
  const created = await fixture.write('/reports/exports', input, owner, 'POST', key); expect(created.statusCode, created.body).toBe(201);
  const receipt = ReportExportResponseSchema.parse(created.json());
  expect((await fixture.read(`/reports/exports/${key}/file`, fixture.admin)).statusCode).toBe(404);
  expect((await fixture.read(`/reports/operations/${key}`, fixture.admin)).json()).toEqual({ state: 'NOT_FOUND' });
  const relogged = await fixture.login(id);
  expect((await fixture.read(`/reports/operations/${key}`, relogged)).json()).toEqual({ state: 'COMPLETED', status: 201, body: receipt });
  expect((await fixture.read(`/reports/exports/${key}/file`, relogged)).statusCode).toBe(200);
  const frontRole = await fixture.write('/staff/' + id + '/access', { enabled: true, roles: ['FRONT_DESK'] }, fixture.admin, 'PUT'); expect(frontRole.statusCode, frontRole.body).toBe(200);
  const front = SessionResponseSchema.parse((await fixture.read('/session', relogged)).json());
  expect(front.capabilities).toEqual(expect.arrayContaining(['reports.read', 'reports.export']));
  expect((await fixture.read(dashboardUrl(), relogged)).statusCode).toBe(200);
  expect((await fixture.read(`/reports/exports/${key}/file`, relogged)).statusCode).toBe(200);
  expect((await fixture.read(`/reports/operations/${key}`, relogged)).json()).toEqual({ state: 'COMPLETED', status: 201, body: receipt });
  expect((await fixture.write('/reports/exports', input, relogged, 'POST', key)).statusCode).toBe(201);
  const revoked = await fixture.write('/staff/' + id + '/access', { enabled: true, roles: ['HOUSEKEEPING'] }, fixture.admin, 'PUT'); expect(revoked.statusCode, revoked.body).toBe(200);
  const cleaner = SessionResponseSchema.parse((await fixture.read('/session', relogged)).json());
  expect(cleaner.roles).toEqual(['HOUSEKEEPING']);
  expect(cleaner.capabilities).not.toContain('reports.read');
  expect(cleaner.capabilities).not.toContain('reports.export');
  expect((await fixture.read(dashboardUrl(), relogged)).statusCode).toBe(403);
  expect((await fixture.read(usageUrl(), relogged)).statusCode).toBe(403);
  expect((await fixture.read(`/reports/exports/${key}/file`, relogged)).statusCode).toBe(403);
  expect((await fixture.read(`/reports/operations/${key}`, relogged)).statusCode).toBe(403);
  expect((await fixture.write('/reports/exports', input, relogged, 'POST', key)).statusCode).toBe(403);
  const restored = await fixture.write('/staff/' + id + '/access', { enabled: true, roles: ['ADMIN'] }, fixture.admin, 'PUT'); expect(restored.statusCode, restored.body).toBe(200);
  await sql`update idempotency set response=jsonb_set(response,'{receipt,expiresAt}','"2000-01-01T00:00:00.000Z"'::jsonb) where actor_id=${id} and operation='report.export' and key=${key}`.execute(fixture.app.runtime.db);
  const expired = await fixture.read(`/reports/exports/${key}/file`, relogged); expect(expired.statusCode).toBe(410); expect(expired.json()).toMatchObject({ code: 'REPORT_EXPORT_EXPIRED' });
  expect((await fixture.read('/reports/usage?from=2025-01-01&to=2027-01-01&groupBy=NONE')).statusCode).toBe(413);
  expect((await fixture.read('/reports/dashboard?date=not-a-date')).statusCode).toBe(400);
  expect((await fixture.write('/reports/exports', input, fixture.cleaner)).statusCode).toBe(403);
}));

it('RPT-03 IAM-04: revocation during XLSX rendering denies download and never writes a success audit', async () => withExportActor(async (owner, id) => {
  const key = randomUUID(), input = { kind: 'DASHBOARD', query: { date: '2025-01-03', buildingId: scenario.building } };
  const created = await fixture.write('/reports/exports', input, owner, 'POST', key); expect(created.statusCode, created.body).toBe(201);
  const xlsx = new ExcelJS.Workbook().xlsx, prototype = Object.getPrototypeOf(xlsx) as typeof xlsx, original = prototype.writeBuffer;
  let rendering = false, release!: () => void, downloading: ReturnType<typeof fixture.read> | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const render = vi.spyOn(prototype, 'writeBuffer').mockImplementation(async function(this: typeof xlsx, options) { rendering = true; await gate; return original.call(this, options); });
  try {
    downloading = fixture.read(`/reports/exports/${key}/file`, owner);
    await vi.waitFor(() => expect(rendering).toBe(true), { timeout: 5000, interval: 10 });
    const revoked = await fixture.write('/staff/' + id + '/access', { enabled: true, roles: ['HOUSEKEEPING'] }, fixture.admin, 'PUT'); expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await fixture.read(dashboardUrl(), owner)).statusCode).toBe(403);
    release(); const denied = await downloading; expect(denied.statusCode, denied.body).toBe(403); expect(denied.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(await fixture.app.runtime.db.selectFrom('audit_event').select('id').where('actor_id', '=', id).where('action', '=', 'report.export').where('entity_id', '=', key).execute()).toHaveLength(1);
    expect(await fixture.app.runtime.db.selectFrom('audit_event').select('id').where('actor_id', '=', id).where('action', '=', 'report.export.downloaded').where('entity_id', '=', key).execute()).toHaveLength(0);
  } finally { release(); try { await downloading; } finally { render.mockRestore(); } }
}));

it('RPT-01 RPT-02 INV-J: an overdue actual stay is visible today but never extends expired plans into tonight or the future seven days', async () => {
  const reply = await fixture.read(`/reports/dashboard?buildingId=${scenario.building}`); expect(reply.statusCode, reply.body).toBe(200);
  const report = DashboardReportResponseSchema.parse(reply.json());
  expect(report.temporalBasis).toBe('ACTUAL_NOW');
  expect(report.metrics.PEOPLE_CURRENT).toMatchObject({ value: null, knownValue: 2, unknownCount: 1 });
  expect(report.metrics.PEOPLE_OVERDUE).toMatchObject({ value: null, knownValue: 2, unknownCount: 1 });
  expect(report.metrics.PEOPLE_TONIGHT.value).toBe(0);
  expect(report.metrics.PEOPLE_FUTURE.value).toBe(0);
  expect(report.future.every(day => day.people.value === 0)).toBe(true);
});

it('RPT-01 INV-E: bounded inventory facts reject overflow without truncation and retain the same shared facts as ordinary room queries', async () => {
  const { reservationInventoryFacts } = await import('../reservation-inventory-facts.js');
  await expect(reservationInventoryFacts(fixture.app.runtime.db, [scenario.rooms[0]!.id], { from: '2025-01-01', to: '2025-01-04', maxRows: 1 })).rejects.toMatchObject({ status: 413, code: 'REPORT_TOO_LARGE' });
  const full = await reservationInventoryFacts(fixture.app.runtime.db, [scenario.rooms[0]!.id]);
  const bounded = await reservationInventoryFacts(fixture.app.runtime.db, [scenario.rooms[0]!.id], { from: '2025-01-01', to: '2025-01-04', maxRows: 100 });
  expect(bounded).toEqual(full);
});

it('RPT-04 INV-F: real same-day A to B to C room moves preserve two person identities and count each completed night and arrival/departure only once', async () => {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), rooms = [randomUUID(), randomUUID(), randomUUID()];
  await fixture.app.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: `合成移房报表${syntheticLabel(building)}`, key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成移房层' }).execute();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 2, gender_policy: 'MALE' }).execute();
    for (const [index, room] of rooms.entries()) {
      await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: type, number: `移房${index + 1}`, kind: 'GUEST' }).execute();
      await db.insertInto('bed').values([1, 2].map(i => ({ id: randomUUID(), room_id: room, label: `床${i}` }))).execute();
    }
  });
  const period = { from: '2025-02-01', to: '2025-02-05' };
  let order = await fixture.create({ source: 'FRONT_DESK', mode: 'PERSON', during: period, contact: null, referrer: null, remarks: '',
    members: [1, 2].map(() => ({ id: randomUUID(), personId: null, name: '合成移房同名', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })),
  });
  const allocation = await fixture.write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version,
    placements: [{ clientId: randomUUID(), mode: 'PERSON', roomId: rooms[0], roomVersion: 1, during: period, allocationMode: 'SHARED', memberIds: order.members.map(member => member.id) }],
  });
  expect(allocation.statusCode, allocation.body).toBe(200); order = ReservationResponseSchema.parse(allocation.json()).reservation;
  order = await scenario.action(order, 'check-in', '2025-02-01T02:00:00Z');
  for (const [index, roomId] of rooms.slice(1).entries()) {
    const stay = order.stays.find(stay => stay.status === 'IN_HOUSE')!;
    const response = await fixture.write(`/reservations/${order.id}/stays/${stay.id}/move`, {
      expectedVersion: order.version, expectedStayVersion: stay.version, targetStayId: randomUUID(), targetRoomId: roomId, targetRoomVersion: 1,
      scope: 'ROOM', allocationMode: 'SHARED', targetManualCards: [], reason: '合成连续移房', occurrence: { kind: 'BACKFILL', occurredAt: `2025-02-02T0${index + 2}:00:00Z`, reason: '合成连续移房' },
    });
    expect(response.statusCode, response.body).toBe(200); order = ReservationResponseSchema.parse(response.json()).reservation;
  }
  const finalStay = order.stays.find(stay => stay.status === 'IN_HOUSE')!;
  const checkout = await fixture.write(`/reservations/${order.id}/stays/check-out`, { expectedVersion: order.version,
    selections: [{ scope: 'ROOM', stayId: finalStay.id, expectedStayVersion: finalStay.version, capacityDisposition: 'RELEASE', returnCardIds: [] }],
    occurrence: { kind: 'BACKFILL', occurredAt: '2025-02-03T02:00:00Z', reason: '合成最终退房' },
  });
  expect(checkout.statusCode, checkout.body).toBe(200);
  const response = await fixture.read(`/reports/usage?from=2025-02-01&to=2025-02-04&groupBy=NONE&buildingId=${building}`);
  expect(response.statusCode, response.body).toBe(200); const report = UsageReportResponseSchema.parse(response.json());
  expect(report.metrics.PERSON_VISITS.value).toBe(2); expect(report.metrics.PERSON_NIGHTS.value).toBe(4); expect(report.metrics.ROOM_NIGHTS.value).toBe(2);
  expect(report.details.filter(row => row.metric === 'PERSON_VISITS').every(row => row.stayIds.length === 3 && row.occupantIds.length === 3)).toBe(true);
  const middle = DashboardReportResponseSchema.parse((await fixture.read(`/reports/dashboard?date=2025-02-02&buildingId=${building}`)).json());
  expect(middle.metrics.PEOPLE_ARRIVING.value).toBe(0); expect(middle.metrics.PEOPLE_DEPARTING.value).toBe(0); expect(middle.metrics.PEOPLE_CURRENT.value).toBe(2);
  const end = DashboardReportResponseSchema.parse((await fixture.read(`/reports/dashboard?date=2025-02-03&buildingId=${building}`)).json());
  expect(end.metrics.PEOPLE_DEPARTING.value).toBe(2); expect(end.metrics.PEOPLE_CURRENT.value).toBe(0);
  await fixture.app.runtime.db.updateTable('room').set({ archived_at: new Date() }).where('id', 'in', rooms).execute();
  const archived = UsageReportResponseSchema.parse((await fixture.read(`/reports/usage?from=2025-02-01&to=2025-02-04&groupBy=NONE&buildingId=${building}`)).json());
  expect(archived.metrics).toEqual(report.metrics);
});

it('RPT-01 RPT-02 RPT-03 INV-J: real future placements and empty FRONT_DESK ROOM_BLOCK show unknown forecasts without roster or bed estimates', async () => {
  const { businessDateAt } = await import('@hms/domain');
  const { reportDateOffset } = await import('../report-query.js');
  const today = businessDateAt(new Date()), building = randomUUID(), floor = randomUUID(), type = randomUUID(), rooms = [randomUUID(), randomUUID(), randomUUID()];
  await fixture.app.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成未来层' }).execute();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 2, gender_policy: 'MALE' }).execute();
    for (const [index, room] of rooms.entries()) {
      await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: type, number: `未来${index + 1}`, kind: 'GUEST' }).execute();
      await db.insertInto('bed').values([1, 2].map(i => ({ id: randomUUID(), room_id: room, label: `床${i}` }))).execute();
    }
  });
  async function reserve(index: number, count: number, from: number, to: number, mode: 'PERSON' | 'ROOM_BLOCK') {
    const period = { from: reportDateOffset(today, from), to: reportDateOffset(today, to) };
    const order = await fixture.create({ source: 'FRONT_DESK', mode, during: period, contact: null, referrer: null, remarks: '',
      members: Array.from({ length: count }, () => ({ id: randomUUID(), personId: null, name: '合成未来客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })),
    });
    const response = await fixture.write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version,
      placements: [{ clientId: randomUUID(), mode, roomId: rooms[index], roomVersion: 1, during: period, allocationMode: mode === 'PERSON' ? 'SHARED' : 'EXCLUSIVE', ...(mode === 'PERSON' ? { memberIds: order.members.map(member => member.id) } : { gender: 'MALE' }) }],
    });
    expect(response.statusCode, response.body).toBe(200); return ReservationResponseSchema.parse(response.json()).reservation;
  }
  await reserve(0, 2, 1, 3, 'PERSON');
  const empty = await reserve(1, 0, 7, 9, 'ROOM_BLOCK'); expect(empty.members).toHaveLength(0);
  const arrived = await reserve(2, 1, 0, 2, 'PERSON');
  const checkin = await fixture.write(`/reservations/${arrived.id}/stays/check-in`, { expectedVersion: arrived.version,
    selections: [{ scope: 'ROOM', stayId: arrived.stays[0]!.id, expectedStayVersion: arrived.stays[0]!.version }], occurrence: { kind: 'NOW' },
  }); expect(checkin.statusCode, checkin.body).toBe(200);
  const reply = await fixture.read(`/reports/dashboard?buildingId=${building}`); expect(reply.statusCode, reply.body).toBe(200);
  const report = DashboardReportResponseSchema.parse(reply.json());
  expect(report.metrics.PEOPLE_CURRENT.value).toBe(1); expect(report.metrics.PEOPLE_ARRIVING.value).toBe(1);
  expect(report.metrics.PEOPLE_TONIGHT.value).toBe(1); expect(report.metrics.PEOPLE_FUTURE).toMatchObject({ value: null, knownValue: 3, unknownCount: 1 });
  expect(report.future[0]!.people.value).toBe(3); expect(report.future[1]!.people.value).toBe(2);
  expect(report.future[6]!.people).toMatchObject({ value: null, knownValue: 0, unknownCount: 1 });
  expect(report.future[6]!.details[0]!.reservationId).toBe(empty.id);
  const future = DashboardReportResponseSchema.parse((await fixture.read(`/reports/dashboard?date=${reportDateOffset(today, 7)}&buildingId=${building}`)).json());
  expect(future.temporalBasis).toBe('PLANNED'); expect(future.metrics.PEOPLE_CURRENT.value).toBeNull();
  expect(future.metrics.ROOMS_HELD.value).toBe(1); expect(future.metrics.PEOPLE_OVERDUE.value).toBe(0);
  const exported = await fixture.write('/reports/exports', { kind: 'DASHBOARD', query: { date: reportDateOffset(today, 7), buildingId: building } }, fixture.admin);
  const receipt = ReportExportResponseSchema.parse(exported.json());
  const file = await fixture.app.app.inject({ url: receipt.downloadUrl, headers: { cookie: fixture.admin.cookie } });
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
  expect(JSON.stringify(workbook.getWorksheet('汇总')!.getSheetValues())).toContain('未登记');
  expect(workbook.getWorksheet('房间入住率')?.getRow(2).getCell(1).value).toBe(future.roomOccupancy.occupiedRooms);
  expect(workbook.getWorksheet('未来逐日明细')?.rowCount).toBe(1 + future.future.reduce((sum, day) => sum + day.details.length, 0));
});

it('IAM-02 RPT-03 PPL-04: front desk exports safe actor-owned workbooks and housekeeping cannot create recover or download', async () => {
  expect((await fixture.read(dashboardUrl(), fixture.front)).statusCode).toBe(200);
  const key = randomUUID(), input = { kind: 'DASHBOARD', query: { date: '2025-01-03', buildingId: scenario.building } };
  const exported = await fixture.write('/reports/exports', input, fixture.front, 'POST', key); expect(exported.statusCode, exported.body).toBe(201);
  expect((await fixture.read(`/reports/operations/${key}`, fixture.front)).json()).toEqual({state:'COMPLETED',status:201,body:exported.json()});
  const file = await fixture.read(`/reports/exports/${key}/file`, fixture.front); expect(file.statusCode).toBe(200);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
  expect(JSON.stringify(workbook.model)).not.toContain('合成同名客');
  expect((await fixture.read(`/reports/operations/${key}`, fixture.admin)).json()).toEqual({state:'NOT_FOUND'});
  expect((await fixture.read(`/reports/exports/${key}/file`, fixture.admin)).statusCode).toBe(404);
  for(const action of ['CREATE','RECEIPT','DOWNLOAD']) {
    const denied=action==='CREATE'?await fixture.write('/reports/exports',input,fixture.cleaner,'POST',key):await fixture.read(action==='RECEIPT'?`/reports/operations/${key}`:`/reports/exports/${key}/file`,fixture.cleaner);
    expect(denied.statusCode,denied.body).toBe(403);
  }
  const audit=await fixture.app.runtime.db.selectFrom('audit_event').select(['action','before_after']).where('actor_id','=','00000000-0000-4000-8000-000000000002').where('entity_id','=',key).where('action','in',['report.export','report.export.downloaded']).execute();
  expect(audit.map(row=>row.action).sort()).toEqual(['report.export','report.export.downloaded']);expect(JSON.stringify(audit)).not.toContain('合成同名客');
});

it.each(['PERSON', 'ROOM_BLOCK'] as const)('RPT-01 RPT-02 RPT-03: planned departure boundary includes unarrived %s on its end day in HTTP and XLSX only', async mode => {
  const { businessDateAt } = await import('@hms/domain');
  const { reportDateOffset } = await import('../report-query.js');
  const clock = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(fixture.app.runtime.db)).rows[0]!.at;
  const today = businessDateAt(clock), departure = reportDateOffset(today, 7);
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), rooms = [randomUUID(), randomUUID(), randomUUID()];
  await fixture.app.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: `合成离开边界${syntheticLabel(building)}`, key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成边界层' }).execute();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 2, gender_policy: 'MALE' }).execute();
    for (const [index, room] of rooms.entries()) {
      await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: type, number: `离开边界${index + 1}`, kind: 'GUEST' }).execute();
      await db.insertInto('bed').values([1, 2].map(i => ({ id: randomUUID(), room_id: room, label: `床${i}` }))).execute();
    }
  });
  async function reserve(index: number, from: number, to: number) {
    const during = { from: reportDateOffset(today, from), to: reportDateOffset(today, to) };
    const order = await fixture.create({ source: 'FRONT_DESK', mode, during, contact: null, referrer: null, remarks: '',
      members: mode === 'PERSON' ? [1, 2].map(() => ({ id: randomUUID(), personId: null, name: '合成待到访客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })) : [],
    });
    const response = await fixture.write(`/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version,
      placements: [{ clientId: randomUUID(), mode, roomId: rooms[index], roomVersion: 1, during, allocationMode: 'EXCLUSIVE',
        ...(mode === 'PERSON' ? { memberIds: order.members.map(member => member.id) } : { gender: 'MALE' }) }],
    });
    expect(response.statusCode, response.body).toBe(200);
    const saved = ReservationResponseSchema.parse(response.json()).reservation;
    expect(saved.stays.every(stay => stay.status === 'RESERVED' && stay.actualCheckInAt === null)).toBe(true);
    return saved;
  }
  const target = await reserve(0, 5, 7), previous = await reserve(1, 3, 6), earlier = await reserve(2, 1, 4);
  const query = { date: departure, buildingId: building };
  const response = await fixture.read(`/reports/dashboard?date=${departure}&buildingId=${building}`);
  expect(response.statusCode, response.body).toBe(200);
  const report = DashboardReportResponseSchema.parse(response.json());
  expect(report.temporalBasis).toBe('PLANNED');
  const leaving = report.details.filter(row => row.metric === 'PEOPLE_DEPARTING');
  expect.soft(report.metrics.PEOPLE_DEPARTING).toMatchObject(mode === 'PERSON'
    ? { value: 2, knownValue: 2, unknownCount: 0, unknownReasons: [] }
    : { value: null, knownValue: 0, unknownCount: 1, unknownReasons: [expect.stringContaining('未登记')] });
  expect.soft(leaving).toHaveLength(mode === 'PERSON' ? 2 : 1);
  expect.soft(new Set(leaving.map(row => row.reservationId))).toEqual(new Set([target.id]));
  expect.soft(leaving.map(row => row.personId).sort()).toEqual(mode === 'PERSON' ? target.members.map(member => member.personId).sort() : [null]);
  expect(leaving.every(row => row.businessDate === departure && row.roomId === rooms[0] && row.stayIds.every(id => target.stays.some(stay => stay.id === id)))).toBe(true);
  expect(report.details.some(row => row.reservationId === previous.id || row.reservationId === earlier.id)).toBe(false);
  for (const metric of ['PEOPLE_CURRENT', 'PEOPLE_TONIGHT', 'PEOPLE_FUTURE'] as const) expect(report.metrics[metric].value).toBe(0);

  const exported = await fixture.write('/reports/exports', { kind: 'DASHBOARD', query }, fixture.admin);
  expect(exported.statusCode, exported.body).toBe(201);
  const receipt = ReportExportResponseSchema.parse(exported.json());
  const file = await fixture.app.app.inject({ url: receipt.downloadUrl, headers: { cookie: fixture.admin.cookie } });
  expect(file.statusCode).toBe(200);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
  const summary = workbook.getWorksheet('汇总')!.getSheetValues().flatMap(value => Array.isArray(value) ? [value] : []);
  const departureRow = summary.find(row => row[2] === '计划离开人数');
  expect.soft(departureRow?.slice(3, 6)).toEqual(mode === 'PERSON' ? [2, 2, 0] : ['未登记', 0, 1]);
  if (mode === 'ROOM_BLOCK') expect.soft(departureRow?.[6]).toContain('未登记');
  const exportedDetails = workbook.getWorksheet('核对明细')!.getSheetValues().flatMap(value => Array.isArray(value) && value[1] === '计划离开人数' ? [value] : []);
  expect.soft(exportedDetails).toHaveLength(mode === 'PERSON' ? 2 : 1);
  expect(exportedDetails.map(row => row[15]).sort()).toEqual(leaving.map(row => row.key).sort());
  expect(exportedDetails.map(row => [row[2], row[3] || null, row[4], row[6], row[8]])).toEqual(leaving.map(row => [row.amount ?? '未登记', row.unknownReason, row.businessDate, row.reservationId, row.roomId]));

  const nextDay = DashboardReportResponseSchema.parse((await fixture.read(`/reports/dashboard?date=${reportDateOffset(departure, 1)}&buildingId=${building}`)).json());
  for (const metric of ['PEOPLE_DEPARTING', 'PEOPLE_CURRENT', 'PEOPLE_TONIGHT', 'PEOPLE_FUTURE'] as const) expect(nextDay.metrics[metric].value).toBe(0);
  expect(nextDay.details.some(row => [target.id, previous.id, earlier.id].includes(row.reservationId ?? ''))).toBe(false);
  const usageResponse = await fixture.read(`/reports/usage?from=${today}&to=${reportDateOffset(departure, 1)}&groupBy=NONE&buildingId=${building}`);
  expect(usageResponse.statusCode, usageResponse.body).toBe(200);
  const usage = UsageReportResponseSchema.parse(usageResponse.json());
  for (const metric of ['PERSON_VISITS', 'PERSON_NIGHTS', 'ROOM_NIGHTS'] as const) expect(usage.metrics[metric]).toMatchObject({ value: 0, knownValue: 0, unknownCount: 0 });
  expect(usage.details).toEqual([]);
});
