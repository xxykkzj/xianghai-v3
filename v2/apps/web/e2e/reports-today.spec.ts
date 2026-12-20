import { logout } from './helpers/session.js';
import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, DraftResponseSchema, ReservationResponseSchema, DashboardReportResponseSchema, type Reservation } from '@hms/contracts';
import { reportLogin, reportWrite, dashboard, dashboardMetric, openReportHelp, closeReportHelp } from './helpers/reports';
const excel = createRequire(new URL('../../api/package.json', import.meta.url))('exceljs') as {
    Workbook: new () => {
        xlsx: {
            load(bytes: Uint8Array): Promise<unknown>;
        };
        model: unknown;
        getWorksheet(name: string): {
            getSheetValues(): unknown[];
        };
    };
};
for (const mode of ['PERSON', 'ROOM_BLOCK'] as const)
    test(`RPT-01 RPT-02 RPT-03：当天${mode}已办待办逐项核对，前台下载同口径安全Excel`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 360, height: 780 });
        await reportLogin(page);
        const now = DashboardReportResponseSchema.parse(await (await page.request.get('/api/reports/dashboard')).json()), today = now.query.date;
        const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10), suffix = crypto.randomUUID().slice(0, 8);
        const building = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', { name: `合成当天统计${suffix}`, keyMode: 'NONE' })).building;
        const floor = FloorResponseSchema.parse(await reportWrite(page, '/floors', { buildingId: building.id, name: '合成当天层', sortOrder: 1 })).floor;
        const type = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', { name: `合成当天型${suffix}`, defaultBedCount: 2, genderPolicy: 'MALE', referencePriceCents: null })).roomType;
        const rooms: ReturnType<typeof RoomResponseSchema.parse>['room'][] = [];
        for (let i = 0; i < 7; i++)
            rooms.push(RoomResponseSchema.parse(await reportWrite(page, '/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number: `当日${i}`, bedCount: 2, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room);
        async function reserve(index: number, from: number, to: number) { const during = { from: day(from), to: day(to) }, draftId = crypto.randomUUID(); const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode, during, contact: null, referrer: null, remarks: '', members: mode === 'PERSON' ? [1, 2].map(() => ({ id: crypto.randomUUID(), personId: null, name: '合成当日同名客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })) : [] } }, 'PUT')).draft; const order = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', { draftId, draftVersion: draft.version })).reservation; return ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version, placements: [{ clientId: crypto.randomUUID(), mode, roomId: rooms[index]!.id, roomVersion: rooms[index]!.version, during, allocationMode: 'EXCLUSIVE', ...(mode === 'PERSON' ? { memberIds: order.members.map(m => m.id) } : { gender: 'MALE' }) }] })).reservation; }
        async function action(order: Reservation, name: 'check-in' | 'check-out', past = false) { const stay = order.stays[0]!; return ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${order.id}/stays/${name}`, { expectedVersion: order.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version, ...(name === 'check-out' ? { capacityDisposition: 'RELEASE', returnCardIds: [] } : {}) }], occurrence: past ? { kind: 'BACKFILL', occurredAt: `${day(-1)}T08:00:00+08:00`, reason: '合成跨日统计' } : { kind: 'NOW' } })).reservation; }
        const pending = await reserve(0, 0, 2), due = await action(await reserve(1, -2, 0), 'check-in', true), arrived = await action(await reserve(2, 0, 2), 'check-in'), departed = await action(await action(await reserve(3, -2, 0), 'check-in', true), 'check-out');
        await reserve(4, -3, -1);
        await reserve(5, 1, 3);
        const source = arrived.stays[0]!;
        await reportWrite(page, `/reservations/${arrived.id}/stays/${source.id}/move`, { expectedVersion: arrived.version, expectedStayVersion: source.version, targetStayId: crypto.randomUUID(), targetRoomId: rooms[6]!.id, targetRoomVersion: rooms[6]!.version, scope: 'ROOM', allocationMode: 'EXCLUSIVE', targetManualCards: [], reason: '合成当天换房去重', occurrence: { kind: 'NOW' } });
        await logout(page);
        await reportLogin(page, '合成前台');
        await dashboard(page, building.id, today);
        await expect(page.getByTestId('report-basis')).toContainText('当前实际状态');
        await expect(page.locator('[data-testid^="metric-"]')).toHaveCount(19);
        await openReportHelp(page, '人数统计口径');
        await expect(page.getByTestId('arrival-departure-basis')).toContainText('还没实际入住');
        await expect(page.getByTestId('arrival-departure-basis')).toContainText('还没退房');
        await closeReportHelp(page, '人数统计口径');
        const report = DashboardReportResponseSchema.parse(await (await page.request.get(`/api/reports/dashboard?date=${today}&buildingId=${building.id}`)).json());
        const targets = { PEOPLE_ARRIVING: arrived, PEOPLE_PENDING_ARRIVAL: pending, PEOPLE_DEPARTING: departed, PEOPLE_PENDING_DEPARTURE: due };
        for (const [metric, order] of Object.entries(targets)) {
            const tile = dashboardMetric(page, metric);
            await expect(tile).toContainText(mode === 'PERSON' ? '2' : '未登记');
            expect(report.metrics[metric as keyof typeof report.metrics]).toMatchObject(mode === 'PERSON' ? { value: 2, knownValue: 2, unknownCount: 0 } : { value: null, knownValue: 0, unknownCount: 1 });
            await tile.click();
            const details = page.getByTestId('report-details');
            await expect(details.locator('li')).toHaveCount(mode === 'PERSON' ? 2 : 1);
            await expect(details.getByRole('link', { name: `核对订单 ${order.reference}`, exact: true })).toHaveCount(mode === 'PERSON' ? 2 : 1);
            if (mode === 'ROOM_BLOCK')
                await expect(details).toContainText('不能据此推算人数');
        }
        expect(await page.getByTestId('dashboard-report').innerText()).not.toContain('合成当日同名客');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('today-pending-360.png'), fullPage: true });
        await page.getByRole('button', { name: '生成 Excel 快照', exact: true }).click();
        await expect(page.getByTestId('report-export-ready')).toBeVisible();
        const event = page.waitForEvent('download');
        await page.getByRole('button', { name: '下载已生成的 Excel', exact: true }).click();
        const download = await event, workbook = new excel.Workbook();
        await workbook.xlsx.load(await readFile((await download.path())!));
        const summary = workbook.getWorksheet('汇总').getSheetValues().filter((row): row is unknown[] => Array.isArray(row));
        for (const label of ['待到人数', '应离未离人数'])
            expect(summary.find(row => row[2] === label)?.slice(3, 6)).toEqual(mode === 'PERSON' ? [2, 2, 0] : ['未登记', 0, 1]);
        expect(JSON.stringify(workbook.model)).not.toContain('合成当日同名客');
        await dashboard(page, building.id, day(1));
        await expect(page.getByTestId('report-basis')).toContainText('计划预测');
        for (const metric of ['PEOPLE_PENDING_ARRIVAL', 'PEOPLE_PENDING_DEPARTURE'])
            await expect(page.getByTestId(`metric-${metric}`)).toHaveCount(0);
        await dashboard(page, building.id, day(-1));
        await expect(page.getByTestId('report-basis')).toContainText('历史日终');
        for (const metric of ['PEOPLE_PENDING_ARRIVAL', 'PEOPLE_PENDING_DEPARTURE'])
            await expect(page.getByTestId(`metric-${metric}`)).toHaveCount(0);
    });
