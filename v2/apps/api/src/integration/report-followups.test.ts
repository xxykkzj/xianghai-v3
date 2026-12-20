import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { sql } from 'kysely';
import ExcelJS from 'exceljs';
import { ReservationResponseSchema, DashboardReportResponseSchema, ReportExportResponseSchema, type Reservation } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { reportDateOffset } from '../report-query.js';
import { teamFixture } from './team-test-fixtures.js';
let fixture: Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async () => { fixture = await teamFixture(); });
afterAll(async () => { await fixture?.app.close(); });
it.each(['PERSON', 'ROOM_BLOCK'] as const)('RPT-01 RPT-02 RPT-03 today %s completed and pending HTTP drilldowns match the real safe XLSX', async (mode) => {
    const db = fixture.app.runtime.db, clock = (await sql<{
        at: Date;
    }> `select clock_timestamp() as at`.execute(db)).rows[0]!.at, today = businessDateAt(clock);
    const building = randomUUID(), floor = randomUUID(), type = randomUUID(), rooms = Array.from({ length: 8 }, () => randomUUID());
    await db.transaction().execute(async (tx) => {
        await tx.insertInto('building').values({ id: building, name: `合成当日统计${syntheticLabel(building)}`, key_mode: 'NONE' }).execute();
        await tx.insertInto('floor').values({ id: floor, building_id: building, name: '合成当日层' }).execute();
        await tx.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 2, gender_policy: 'MALE' }).execute();
        for (const [index, room] of rooms.entries()) {
            await tx.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: type, number: `当日${index}`, kind: 'GUEST' }).execute();
            await tx.insertInto('bed').values([1, 2].map(n => ({ id: randomUUID(), room_id: room, label: `床${n}` }))).execute();
        }
    });
    async function reserve(index: number, from: number, to: number) {
        const during = { from: reportDateOffset(today, from), to: reportDateOffset(today, to) };
        const created = await fixture.create({ source: 'FRONT_DESK', mode, during, contact: null, referrer: null, remarks: '', members: mode === 'PERSON' ? [1, 2].map(() => ({ id: randomUUID(), personId: null, name: '合成同名当天客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })) : [] });
        const response = await fixture.write(`/reservations/${created.id}/allocation/commit`, { expectedVersion: created.version, placements: [{ clientId: randomUUID(), mode, roomId: rooms[index], roomVersion: 1, during, allocationMode: 'EXCLUSIVE', ...(mode === 'PERSON' ? { memberIds: created.members.map(m => m.id) } : { gender: 'MALE' }) }] });
        expect(response.statusCode, response.body).toBe(200);
        return ReservationResponseSchema.parse(response.json()).reservation;
    }
    async function action(order: Reservation, name: 'check-in' | 'check-out', past = false) { const stay = order.stays[0]!; const response = await fixture.write(`/reservations/${order.id}/stays/${name}`, { expectedVersion: order.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version, ...(name === 'check-out' ? { capacityDisposition: 'RELEASE', returnCardIds: [] } : {}) }], occurrence: past ? { kind: 'BACKFILL', occurredAt: `${reportDateOffset(today, -1)}T08:00:00+08:00`, reason: '合成跨日统计' } : { kind: 'NOW' } }); expect(response.statusCode, response.body).toBe(200); return ReservationResponseSchema.parse(response.json()).reservation; }
    const pending = await reserve(0, 0, 2), due = await action(await reserve(1, -2, 0), 'check-in', true);
    const neverArrivedDue = await reserve(7, -2, 0);
    let arrived = await action(await reserve(2, 0, 2), 'check-in');
    const departed = await action(await action(await reserve(3, -2, 0), 'check-in', true), 'check-out');
    const yesterday = await reserve(4, -3, -1), tomorrow = await reserve(5, 1, 3);
    const source = arrived.stays[0]!;
    const moved = await fixture.write(`/reservations/${arrived.id}/stays/${source.id}/move`, { expectedVersion: arrived.version, expectedStayVersion: source.version, targetStayId: randomUUID(), targetRoomId: rooms[6], targetRoomVersion: 1, scope: 'ROOM', allocationMode: 'EXCLUSIVE', targetManualCards: [], reason: '合成当天换房去重', occurrence: { kind: 'NOW' } });
    expect(moved.statusCode, moved.body).toBe(200);
    arrived = ReservationResponseSchema.parse(moved.json()).reservation;
    const reportReply = await fixture.read(`/reports/dashboard?buildingId=${building}`);
    expect(reportReply.statusCode, reportReply.body).toBe(200);
    const report = DashboardReportResponseSchema.parse(reportReply.json());
    expect(report.temporalBasis).toBe('ACTUAL_NOW');
    expect(report.query.date).toBe(today);
    const targets = { PEOPLE_ARRIVING: arrived, PEOPLE_PENDING_ARRIVAL: pending, PEOPLE_DEPARTING: departed, PEOPLE_PENDING_DEPARTURE: due };
    for (const [metric, order] of Object.entries(targets)) {
        expect.soft(report.metrics[metric as keyof typeof report.metrics], metric).toMatchObject(mode === 'PERSON' ? { value: 2, knownValue: 2, unknownCount: 0 } : { value: null, knownValue: 0, unknownCount: 1 });
        const details = report.details.filter(row => row.metric === metric);
        expect.soft(details, metric).toHaveLength(mode === 'PERSON' ? 2 : 1);
        expect.soft(new Set(details.map(row => row.reservationId)), metric).toEqual(new Set([order.id]));
        if (mode === 'PERSON')
            expect.soft(details.map(row => row.personId).sort(), metric).toEqual(order.members.map(m => m.personId).sort());
        else
            expect.soft(details[0]?.unknownReason).toContain('未登记');
    }
    expect(report.details.filter(row => row.metric.startsWith('PEOPLE_PENDING_')).some(row => [yesterday.id, tomorrow.id, arrived.id, departed.id, neverArrivedDue.id].includes(row.reservationId ?? ''))).toBe(false);
    expect(reportReply.body).not.toContain('合成同名当天客');
    const created = await fixture.write('/reports/exports', { kind: 'DASHBOARD', query: { date: today, buildingId: building } }, fixture.admin);
    expect(created.statusCode, created.body).toBe(201);
    const receipt = ReportExportResponseSchema.parse(created.json());
    const file = await fixture.app.app.inject({ url: receipt.downloadUrl, headers: { cookie: fixture.admin.cookie } });
    expect(file.statusCode).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
    const summary = workbook.getWorksheet('汇总')!.getSheetValues().flatMap(v => Array.isArray(v) ? [v] : []), rows = workbook.getWorksheet('核对明细')!.getSheetValues().flatMap(v => Array.isArray(v) ? [v] : []);
    for (const [metric, label] of [['PEOPLE_ARRIVING', '当日已到店人数'], ['PEOPLE_PENDING_ARRIVAL', '待到人数'], ['PEOPLE_DEPARTING', '当日已离店人数'], ['PEOPLE_PENDING_DEPARTURE', '应离未离人数']] as const) {
        const value = report.metrics[metric];
        expect.soft(summary.find(row => row[2] === label)?.slice(3, 6), label).toEqual([value.value ?? '未登记', value.knownValue, value.unknownCount]);
        expect.soft(rows.filter(row => row[1] === label).map(row => row[15]).sort(), label).toEqual(report.details.filter(row => row.metric === metric).map(row => row.key).sort());
    }
    expect(JSON.stringify(workbook.model)).not.toContain('合成同名当天客');
});
it('RPT-03 INV-G legacy frozen exports recover the original metrics without inventing pending zeroes after current facts change', async () => {
    const db = fixture.app.runtime.db, building = randomUUID(), floor = randomUUID(), key = randomUUID();
    await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成旧回执层' }).execute();
    const query = { date: businessDateAt(new Date()), buildingId: building };
    const reply = await fixture.write('/reports/exports', { kind: 'DASHBOARD', query }, fixture.admin, 'POST', key);
    expect(reply.statusCode, reply.body).toBe(201);
    const receipt = ReportExportResponseSchema.parse(reply.json());
    await sql `update idempotency set response=response #- '{snapshot,metrics,PEOPLE_PENDING_ARRIVAL}' #- '{snapshot,metrics,PEOPLE_PENDING_DEPARTURE}' #- '{snapshot,unallocatedPendingArrivals}' where operation='report.export' and key=${key}`.execute(db);
    const frozen = await db.selectFrom('idempotency').select('response').where('operation', '=', 'report.export').where('key', '=', key).executeTakeFirstOrThrow();
    const type = randomUUID();
    await db.insertInto('room_type').values({ id: type, name: syntheticLabel(type), default_bed_count: 1, gender_policy: 'ANY' }).execute();
    await db.transaction().execute(async (tx) => { const room = randomUUID(); await tx.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: type, kind: 'GUEST', number: '合成快照后新增房' }).execute(); await tx.insertInto('bed').values({ id: randomUUID(), room_id: room, label: '合成床' }).execute(); });
    const current = await fixture.read(`/reports/dashboard?date=${query.date}&buildingId=${building}`);
    expect(current.statusCode, current.body).toBe(200);
    expect(DashboardReportResponseSchema.parse(current.json()).metrics.ROOMS_TOTAL.value).toBe(1);
    expect((await fixture.read(`/reports/operations/${key}`, fixture.admin)).json()).toEqual({ state: 'COMPLETED', status: 201, body: receipt });
    const file = await fixture.read(`/reports/exports/${key}/file`, fixture.admin);
    expect(file.statusCode, file.statusCode === 200 ? 'XLSX' : file.body).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
    const rows = workbook.getWorksheet('汇总')!.getSheetValues().flatMap(v => Array.isArray(v) ? [v] : []);
    expect(rows.find(row => row[2] === '客房总数')?.[3]).toBe(0);
    expect(JSON.stringify(workbook.model)).not.toContain('合成快照后新增房');
    expect(rows.some(row => ['待到人数', '应离未离人数'].includes(String(row[2])))).toBe(false);
    expect((await db.selectFrom('idempotency').select('response').where('operation', '=', 'report.export').where('key', '=', key).executeTakeFirstOrThrow()).response).toEqual(frozen.response);
});
