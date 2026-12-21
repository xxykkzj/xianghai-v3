import { logout } from './helpers/session.js';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import {
    BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema,
    DraftResponseSchema, ReservationResponseSchema, type Reservation, DashboardReportResponseSchema,
    UsageReportResponseSchema,
    ReportExportResponseSchema,
    REPORT_DASHBOARD_METRICS,
    REPORT_USAGE_METRICS,
} from '@hms/contracts';
import { dashboard, dashboardMetric, usage, reportLogin, reportScenario, reportWrite, openReportHelp, closeReportHelp } from './helpers/reports';
interface Workbook {
    xlsx: { load(bytes: Uint8Array): Promise<unknown> };
    model: unknown;
    getWorksheet(name: string): { getSheetValues(): unknown[] } | undefined;
}
const excel = createRequire(new URL('../../api/package.json', import.meta.url))('exceljs') as {
    Workbook: new () => Workbook;
};
let context: BrowserContext, fixture: Awaited<ReturnType<typeof reportScenario>>;
const exportStaffId = '00000000-0000-4000-8000-000000000004';

async function withExportAdministrator(page: Page, browser: Browser, perform: (admin: Page) => Promise<void>) {
    const admin = await browser.newPage();
    try {
        await reportLogin(admin);
        await reportWrite(admin, `/staff/${exportStaffId}/access`, { enabled: true, roles: ['ADMIN'] }, 'PUT');
        await reportLogin(page, '合成待授权');
        await perform(admin);
    } finally {
        try {
            await reportWrite(admin, `/staff/${exportStaffId}/access`, { enabled: true, roles: [] }, 'PUT');
        } finally {
            await admin.close();
        }
    }
}

test.beforeAll('建立隔离合成统计事实', async ({ browser }) => {
    test.setTimeout(60_000);
    context = await browser.newContext();
    const page = await context.newPage();
    await reportLogin(page);
    fixture = await reportScenario(page);
    await page.close();
});
test.afterAll(async () => {
    await context?.close();
});

test('RPT-01 RPT-02：入住率按物理房间核对，同房两人不能计为两房', async ({ page }) => {
    await reportLogin(page, '合成前台');
    await dashboard(page, fixture.pairBuilding.id);
    await expect(page.getByTestId('report-basis')).toContainText(fixture.pairBuilding.name);
    await page.getByLabel('统计楼栋', { exact: true }).selectOption(fixture.emptyBuilding.id);
    await expect(page.getByTestId('report-basis')).toContainText(fixture.pairBuilding.name);
    await expect(page.getByTestId('report-basis')).not.toContainText(fixture.emptyBuilding.name);
    const ratio = page.getByTestId('room-occupancy');
    await expect(ratio).toContainText('占用 1 间 ÷ 客房 1 间');
    await ratio.getByRole('button', { name: /查看占用明细/ }).click();
    const detail = page.getByTestId('report-details');
    await expect(detail).toContainText('占用房间分子 1 间');
    await expect(detail).toContainText('每个物理房间只计一次');
    await expect(detail).not.toContainText('已知明细合计');
    await expect(detail).not.toContainText('计入 1');
    await expect(detail.locator('li')).toHaveCount(2);
    await expect(detail.getByRole('link', { name: `核对订单 ${fixture.pair.reference}`, exact: true })).toHaveCount(2);
});

test('RPT-01 RPT-02 INV-J：十七指标与七日明细同快照，按房名单24不冒充实际人数', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await reportLogin(page);
    await dashboard(page, fixture.building.id);
    const report = DashboardReportResponseSchema.parse(
        await (
            await page.request.get(`/api/reports/dashboard?date=2025-01-03&buildingId=${fixture.building.id}`)
        ).json(),
    );
    await expect(page.getByTestId('report-basis')).toContainText('历史日终实际状态');
    await expect(dashboardMetric(page, 'PEOPLE_ARRIVING')).toContainText('当日已到店人数');
    await expect(dashboardMetric(page, 'PEOPLE_DEPARTING')).toContainText('当日已离店人数');
    await expect(page.getByTestId('arrival-departure-basis')).not.toBeVisible();
    await openReportHelp(page, '人数统计口径');
    await expect(page.getByTestId('arrival-departure-basis')).toContainText('已实际办理');
    await closeReportHelp(page, '人数统计口径');
    await openReportHelp(page, '计划住宿人数统计口径');
    await expect(page.getByTestId('planned-stay-basis')).toContainText('按客档跨七天去重');
    await expect(page.getByTestId('planned-stay-basis')).toContainText('不是预计新到达人数');
    await closeReportHelp(page, '计划住宿人数统计口径');
    await expect(dashboardMetric(page, 'PEOPLE_TONIGHT')).toContainText('当晚计划住宿人数');
    await expect(dashboardMetric(page, 'PEOPLE_FUTURE')).toContainText('后七天计划住宿人数（去重）');
    const current = dashboardMetric(page, 'PEOPLE_CURRENT');
    await expect(current).toContainText('未登记');
    await expect(current).toContainText('已知小计 2');
    await expect(current).toContainText('未登记范围 1 项');
    await expect(current).not.toContainText('24');
    await expect(page.locator('[data-testid^="metric-"]')).toHaveCount(17);
    const futureTable = page.getByRole('table', { name: '后七天每日计划住宿人数', exact: true });
    await expect(futureTable.locator('thead th')).toHaveCount(7);
    await expect(futureTable.locator('tbody tr')).toHaveCount(1);
    await expect(futureTable.locator('tbody td')).toHaveCount(7);
    for (const metric of REPORT_DASHBOARD_METRICS.filter(metric => !metric.startsWith('PEOPLE_PENDING_'))) {
        const value = report.metrics[metric], metricRow = dashboardMetric(page, metric);
        await expect(metricRow.locator('.report-number')).toHaveText(value.value === null ? '未登记' : String(value.value));
        if (value.value === null) {
            await expect(metricRow).toContainText(`已知小计 ${value.knownValue}`);
            await expect(metricRow).toContainText(`未登记范围 ${value.unknownCount} 项`);
            for (const reason of value.unknownReasons) await expect(metricRow).toContainText(reason);
        }
        await page.getByTestId(`metric-${metric}`).click();
        const rows = report.details.filter((row) => row.metric === metric);
        await expect(page.getByTestId('report-details').locator('li')).toHaveCount(rows.length);
        await expect(page.getByTestId('report-details')).toContainText(
            `已知明细合计 ${report.metrics[metric].knownValue}`,
        );
    }
    for (const day of report.future) {
        await page.getByTestId(`forecast-${day.date}`).click();
        await expect(page.getByTestId('report-details').locator('li')).toHaveCount(day.details.length);
        await expect(page.getByTestId('report-details')).toContainText(`${day.date}计划住宿人数`);
    }
    expect(await page.getByTestId('dashboard-report').innerText()).not.toContain('合成同名统计客');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await openReportHelp(page, '人数统计口径');
    await page.getByRole('link', { name: '查看今日前台待办', exact: true }).click();
    await expect(page).toHaveURL(/#frontdesk-worklist$/);
    await expect(page.locator('#frontdesk-worklist')).toBeInViewport();
    await expect(page.locator('#frontdesk-worklist')).toContainText('今日待入住');
    await expect(page.locator('#frontdesk-worklist')).toContainText('今日计划离开');
    await expect(page.getByTestId('dashboard-report')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('RPT-01：未来预测清楚标注，零客房入住率不适用，迟到查询不能覆盖新日期', async ({ page }) => {
    await reportLogin(page);
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    await dashboard(page, fixture.emptyBuilding.id, today);
    await expect(page.getByTestId('report-basis')).toContainText('当前实际状态');
    await expect(dashboardMetric(page, 'PEOPLE_ARRIVING')).toContainText('当日已到店人数');
    await expect(dashboardMetric(page, 'PEOPLE_DEPARTING')).toContainText('当日已离店人数');
    await openReportHelp(page, '人数统计口径');
    await expect(page.getByTestId('arrival-departure-basis')).toContainText('已实际办理');
    await closeReportHelp(page, '人数统计口径');
    await dashboard(page, fixture.emptyBuilding.id, '2099-01-03');
    await expect(page.getByTestId('report-basis')).toContainText('计划预测');
    await expect(page.getByTestId('room-occupancy')).toContainText('不适用');
    await expect(dashboardMetric(page, 'PEOPLE_CURRENT')).toContainText('计划');
    await expect(dashboardMetric(page, 'PEOPLE_ARRIVING')).toContainText('计划到达');
    await expect(dashboardMetric(page, 'PEOPLE_DEPARTING')).toContainText('计划离开');
    await openReportHelp(page, '人数统计口径');
    await expect(page.getByTestId('arrival-departure-basis')).toContainText('所选日期的有效住宿计划');
    await expect(page.getByTestId('arrival-departure-basis')).not.toContainText('已实际办理');
    await closeReportHelp(page, '人数统计口径');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
        started = resolve;
    });
    await page.route('**/api/reports/dashboard?*', async (route) => {
        if (new URL(route.request().url()).searchParams.get('date') !== '2099-01-04') {
            await route.continue();
            return;
        }
        const response = await route.fetch();
        started();
        await held;
        await route.fulfill({ response }).catch(() => undefined);
    });
    await page.getByLabel('统计日期', { exact: true }).fill('2099-01-04');
    await page.getByRole('button', { name: '查询工作台统计', exact: true }).click();
    await waiting;
    await page.getByLabel('统计日期', { exact: true }).fill('2099-01-05');
    await page.getByRole('button', { name: '查询工作台统计', exact: true }).click({ timeout: 2000 });
    await expect(page.getByTestId('report-basis')).toContainText('2099-01-05');
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await expect(page.getByTestId('report-basis')).toContainText('2099-01-05');
});

test('RPT-04 INV-J：区间实际人次人晚房晚按来源和类别核对，零晚与未使用保留正确统计', async ({ page }) => {
    await reportLogin(page, '合成前台');
    await usage(page, fixture.building.id, 'SOURCE');
    await openReportHelp(page, '区间统计口径');
    await expect(page.locator('.help-tip-popover:visible')).toContainText('人次按客档与订单去重');
    await expect(page.locator('.help-tip-popover:visible')).toContainText('同日换房不会重复计算同一人的一晚');
    await closeReportHelp(page, '区间统计口径');
    await expect(page.getByTestId('usage-basis')).toContainText(fixture.building.name);
    await page.getByLabel('统计楼栋', { exact: true }).selectOption(fixture.emptyBuilding.id);
    await expect(page.getByTestId('usage-basis')).toContainText(fixture.building.name);
    await expect(page.getByTestId('usage-basis')).not.toContainText(fixture.emptyBuilding.name);
    await page.getByLabel('统计楼栋', { exact: true }).selectOption(fixture.building.id);
    await expect(page.getByTestId('report-groups')).toContainText('前台预约');
    await expect(page.getByTestId('report-groups')).toContainText('团队');
    await expect(page.getByTestId('report-groups')).not.toContainText('FRONT_DESK');
    const report = UsageReportResponseSchema.parse(
        await (
            await page.request.get(
                `/api/reports/usage?from=2025-01-01&to=2025-01-04&groupBy=SOURCE&buildingId=${fixture.building.id}`,
            )
        ).json(),
    );
    expect(report.metrics.PERSON_VISITS).toMatchObject({ value: null, knownValue: 3 });
    expect(report.metrics.PERSON_NIGHTS).toMatchObject({ value: null, knownValue: 4 });
    expect(report.metrics.ROOM_NIGHTS.value).toBe(4);
    for (const group of report.groups)
        for (const metric of REPORT_USAGE_METRICS) {
            const label = { PERSON_VISITS: '人次', PERSON_NIGHTS: '人晚', ROOM_NIGHTS: '房晚' }[metric];
            await page.getByRole('button', { name: `${group.label} ${label}，查看明细`, exact: true }).click();
            const rows = report.details.filter((row) => row.metric === metric && group.detailKeys.includes(row.key));
            await expect(page.getByTestId('report-details').locator('li')).toHaveCount(rows.length);
            await expect(page.getByTestId('report-details')).toContainText(
                `已知明细合计 ${group.metrics[metric].knownValue}`,
            );
        }
    await page.getByLabel('分组方式', { exact: true }).selectOption('TEAM_CATEGORY');
    await page.getByRole('button', { name: '查询区间统计', exact: true }).click();
    await expect(page.getByTestId('report-groups')).toContainText(fixture.category.name);
    await page.getByLabel('统计来源', { exact: true }).selectOption('TEAM');
    await page.getByRole('button', { name: '查询区间统计', exact: true }).click();
    await expect(page.getByTestId('metric-PERSON_VISITS')).toContainText('未登记');
    await expect(page.getByTestId('metric-PERSON_VISITS')).toContainText('已知小计 0');
    await expect(page.getByTestId('metric-ROOM_NIGHTS')).toContainText('2');
});

test('RPT-01 RPT-03 IAM-02：前台可查看统计并生成下载不含个人资料的Excel', async ({ page }) => {
    await reportLogin(page, '合成前台');
    await dashboard(page, fixture.building.id);
    await expect(page.getByRole('region', { name: '统计导出', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '生成 Excel 快照', exact: true }).click();
    await expect(page.getByTestId('report-export-ready')).toBeVisible();
    const downloadEvent=page.waitForEvent('download');
    await page.getByRole('button', { name: '下载已生成的 Excel', exact: true }).click();
    const download=await downloadEvent,workbook=new excel.Workbook();await workbook.xlsx.load(await readFile((await download.path())!));
    expect(JSON.stringify(workbook.model)).not.toContain('合成同名统计客');
    expect(JSON.stringify(workbook.getWorksheet('汇总')!.getSheetValues())).toContain('未登记');
    await usage(page, fixture.building.id);
    await expect(page.getByRole('button', { name: '生成 Excel 快照', exact: true })).toBeVisible();
});

test('RPT-03 PPL-04：生成响应丢失后只存UUID，刷新恢复同一快照并下载真实安全xlsx', async ({ page, browser }) => {
    await withExportAdministrator(page, browser, async () => {
        await dashboard(page, fixture.building.id);
        let exportKey = '';
        await page.route(
            '**/api/reports/exports',
            async (route) => {
                exportKey = route.request().headers()['idempotency-key'] ?? '';
                await route.fetch();
                await route.abort('connectionfailed');
            },
            { times: 1 },
        );
        await page.getByRole('button', { name: '生成 Excel 快照', exact: true }).click();
        await expect(page.getByRole('alert')).toContainText('结果尚未确认');
        const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
        expect(stored).toContain(exportKey);
        expect(stored).not.toContain(fixture.building.id);
        expect(stored).not.toContain('合成同名统计客');
        await page.getByRole('tab', { name: '区间统计', exact: true }).click();
        await expect(page.getByTestId('dashboard-report')).toHaveCount(0);
        await expect(page.getByTestId('usage-report')).toBeVisible();
        await expect(page.getByRole('button', { name: '用原请求核对', exact: true })).toHaveCount(0);
        await page.getByRole('tab', { name: '当日概况', exact: true }).click();
        await expect(page.getByTestId('usage-report')).toHaveCount(0);
        await expect(page.getByRole('alert')).toContainText('结果尚未确认');
        await page.reload();
        await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
        await expect(page.getByTestId('report-export-ready')).toBeVisible();
        const downloadEvent = page.waitForEvent('download');
        await page.getByRole('button', { name: '下载已生成的 Excel', exact: true }).click();
        const download = await downloadEvent;
        expect(download.suggestedFilename()).toContain(exportKey);
        const path = await download.path();
        expect(path).not.toBeNull();
        const workbook = new excel.Workbook();
        await workbook.xlsx.load(await readFile(path!));
        const rows = workbook
            .getWorksheet('汇总')!
            .getSheetValues()
            .filter((row): row is unknown[] => Array.isArray(row));
        expect(rows.find((row) => row[2] === '实际在住人数')?.slice(2, 7)).toEqual([
            '实际在住人数',
            '未登记',
            2,
            1,
            expect.stringContaining('未登记'),
        ]);
        expect(JSON.stringify(workbook.getWorksheet('核对明细')!.getSheetValues())).toContain("'=SUM(1,2)");
        expect(JSON.stringify(workbook.model)).not.toContain('合成同名统计客');
    });
});

test('RPT-03 RPT-04：不分组Excel总计只有一份，区间超过366天明确拒绝', async ({ page, browser }) => {
    await withExportAdministrator(page, browser, async () => {
        await usage(page, fixture.building.id);
        await page.getByRole('button', { name: '生成 Excel 快照', exact: true }).click();
        await expect(page.getByTestId('report-export-ready')).toBeVisible();
        const downloadEvent = page.waitForEvent('download');
        await page.getByRole('button', { name: '下载已生成的 Excel', exact: true }).click();
        const download = await downloadEvent;
        const workbook = new excel.Workbook();
        await workbook.xlsx.load(await readFile((await download.path())!));
        const rows = workbook
            .getWorksheet('汇总')!
            .getSheetValues()
            .filter((row): row is unknown[] => Array.isArray(row));
        for (const metric of ['人次', '人晚', '房晚']) expect(rows.filter((row) => row[2] === metric)).toHaveLength(1);
        await page.getByLabel('统计结束日期（不含）', { exact: true }).fill('2027-01-01');
        await page.getByRole('button', { name: '查询区间统计', exact: true }).click();
        await expect(page.getByRole('alert')).toContainText('不超过366天');
        await expect(page.getByRole('button', { name: '生成 Excel 快照', exact: true })).toBeDisabled();
    });
});

test('RPT-03 IAM-04：撤销报表权限后点击下载被拒并移除导出入口', async ({ page, browser }) => {
    await withExportAdministrator(page, browser, async (admin) => {
        await dashboard(page, fixture.building.id);
        const response = page.waitForResponse(
            (item) => item.url().endsWith('/api/reports/exports') && item.request().method() === 'POST',
        );
        await page.getByRole('button', { name: '生成 Excel 快照', exact: true }).click();
        const metadata = ReportExportResponseSchema.parse(await (await response).json());
        await expect(page.getByTestId('report-export-ready')).toBeVisible();

        await reportWrite(admin, `/staff/${exportStaffId}/access`, { enabled: true, roles: ['HOUSEKEEPING'] }, 'PUT');
        const rejectedDownload = page.waitForResponse(
            (item) => item.url().endsWith(metadata.downloadUrl) && item.request().method() === 'GET',
        );
        await page.getByRole('button', { name: '下载已生成的 Excel', exact: true }).click();
        expect((await rejectedDownload).status()).toBe(403);
        await expect(page.getByRole('region', { name: '统计导出', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: '下载已生成的 Excel', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: '生成 Excel 快照', exact: true })).toHaveCount(0);
        await page.goto('/reports');
        await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面', exact: true })).toBeVisible();
    });
    await logout(page);
    await reportLogin(page, '合成保洁');
    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面', exact: true })).toBeVisible();
});

for (const mode of ['PERSON', 'ROOM_BLOCK'] as const)
    test(`RPT-01 RPT-02：当天${mode}已办待办钻取与跨日切换`, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 780 });
        await reportLogin(page);
        const now = DashboardReportResponseSchema.parse(await (await page.request.get('/api/reports/dashboard')).json()), today = now.query.date;
        const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10), suffix = crypto.randomUUID().slice(0, 8);
        const building = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', { name: `合成当天统计${suffix}`, keyMode: 'NONE' })).building;
        const floor = FloorResponseSchema.parse(await reportWrite(page, '/floors', { buildingId: building.id, name: '合成当天层', sortOrder: 1 })).floor;
        const type = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', { name: `合成当天型${suffix}`, defaultBedCount: 2, genderPolicy: 'MALE', referencePriceCents: null })).roomType;
        const rooms: ReturnType<typeof RoomResponseSchema.parse>['room'][] = [];
        for (let i = 0; i < 4; i++)
            rooms.push(RoomResponseSchema.parse(await reportWrite(page, '/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number: `当日${i}`, bedCount: 2, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room);
        async function reserve(index: number, from: number, to: number) { const during = { from: day(from), to: day(to) }, draftId = crypto.randomUUID(); const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode, during, contact: null, referrer: null, remarks: '', members: mode === 'PERSON' ? [1, 2].map(() => ({ id: crypto.randomUUID(), personId: null, name: '合成当日同名客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } })) : [] } }, 'PUT')).draft; const order = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', { draftId, draftVersion: draft.version })).reservation; return ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${order.id}/allocation/commit`, { expectedVersion: order.version, placements: [{ clientId: crypto.randomUUID(), mode, roomId: rooms[index]!.id, roomVersion: rooms[index]!.version, during, allocationMode: 'EXCLUSIVE', ...(mode === 'PERSON' ? { memberIds: order.members.map(m => m.id) } : { gender: 'MALE' }) }] })).reservation; }
        async function action(order: Reservation, name: 'check-in' | 'check-out', past = false) { const stay = order.stays[0]!; return ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${order.id}/stays/${name}`, { expectedVersion: order.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version, ...(name === 'check-out' ? { capacityDisposition: 'RELEASE', returnCardIds: [] } : {}) }], occurrence: past ? { kind: 'BACKFILL', occurredAt: `${day(-1)}T08:00:00+08:00`, reason: '合成跨日统计' } : { kind: 'NOW' } })).reservation; }
        const pending = await reserve(0, 0, 2), due = await action(await reserve(1, -2, 0), 'check-in', true), arrived = await action(await reserve(2, 0, 2), 'check-in'), departed = await action(await action(await reserve(3, -2, 0), 'check-in', true), 'check-out');
        await logout(page);
        await reportLogin(page, '合成前台');
        await dashboard(page, building.id, today);
        await expect(page.getByTestId('report-basis')).toContainText('当前实际状态');
        await expect(page.locator('[data-testid^="metric-"]')).toHaveCount(19);
        await openReportHelp(page, '人数统计口径');
        await expect(page.getByTestId('arrival-departure-basis')).toContainText('还没实际入住');
        await expect(page.getByTestId('arrival-departure-basis')).toContainText('还没退房');
        await closeReportHelp(page, '人数统计口径');
        const targets = { PEOPLE_ARRIVING: arrived, PEOPLE_PENDING_ARRIVAL: pending, PEOPLE_DEPARTING: departed, PEOPLE_PENDING_DEPARTURE: due };
        for (const [metric, order] of Object.entries(targets)) {
            const tile = dashboardMetric(page, metric);
            await expect(tile).toContainText(mode === 'PERSON' ? '2' : '未登记');
            await tile.click();
            const details = page.getByTestId('report-details');
            await expect(details.locator('li')).toHaveCount(mode === 'PERSON' ? 2 : 1);
            await expect(details.getByRole('link', { name: `核对订单 ${order.reference}`, exact: true })).toHaveCount(mode === 'PERSON' ? 2 : 1);
            if (mode === 'ROOM_BLOCK')
                await expect(details).toContainText('不能据此推算人数');
        }
        expect(await page.getByTestId('dashboard-report').innerText()).not.toContain('合成当日同名客');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await dashboard(page, building.id, day(1));
        await expect(page.getByTestId('report-basis')).toContainText('计划预测');
        for (const metric of ['PEOPLE_PENDING_ARRIVAL', 'PEOPLE_PENDING_DEPARTURE'])
            await expect(page.getByTestId(`metric-${metric}`)).toHaveCount(0);
        await dashboard(page, building.id, day(-1));
        await expect(page.getByTestId('report-basis')).toContainText('历史日终');
        for (const metric of ['PEOPLE_PENDING_ARRIVAL', 'PEOPLE_PENDING_DEPARTURE'])
            await expect(page.getByTestId(`metric-${metric}`)).toHaveCount(0);
    });

test('RPT-01 RPT-02：全院待分房多订单钻取与楼栋筛选',async({page})=>{
 await page.setViewportSize({width:360,height:780});await reportLogin(page);
 const initial=DashboardReportResponseSchema.parse(await(await page.request.get('/api/reports/dashboard')).json()),today=initial.query.date,during={from:today,to:new Date(Date.parse(`${today}T00:00:00Z`)+2*86400000).toISOString().slice(0,10)},suffix=crypto.randomUUID().slice(0,8);
 const building=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:`合成待分房${suffix}`,keyMode:'NONE'})).building;
 const empty=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:`合成空楼${suffix}`,keyMode:'NONE'})).building;
 const floor=FloorResponseSchema.parse(await reportWrite(page,'/floors',{buildingId:building.id,name:'合成层',sortOrder:1})).floor;
 const type=RoomTypeResponseSchema.parse(await reportWrite(page,'/room-types',{name:`合成待分房型${suffix}`,defaultBedCount:3,genderPolicy:'MALE',referencePriceCents:null})).roomType;
 const room=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:type.id,kind:'GUEST',number:'合成待分房101',bedCount:3,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room;
 async function order(count:number,mode:'PERSON'|'ROOM_BLOCK'='PERSON',personId:string|null=null){const id=crypto.randomUUID(),draft=DraftResponseSchema.parse(await reportWrite(page,`/reservation-drafts/${id}`,{expectedVersion:0,payload:{source:'TEAM',mode,during,contact:{name:'合成班主任',phone:null},referrer:null,remarks:'',members:Array.from({length:count},()=>({id:crypto.randomUUID(),personId,name:'合成待分房隐私名称',gender:'MALE',phone:null,document:{action:'CLEAR'}}))}},'PUT')).draft;return ReservationResponseSchema.parse(await reportWrite(page,'/reservations',{draftId:id,draftVersion:draft.version})).reservation;}
 const base=await order(3),assigned=ReservationResponseSchema.parse(await reportWrite(page,`/reservations/${base.id}/allocation/commit`,{expectedVersion:base.version,placements:[{clientId:crypto.randomUUID(),mode:'PERSON',roomId:room.id,roomVersion:room.version,during,allocationMode:'EXCLUSIVE',memberIds:base.members.slice(0,2).map(m=>m.id)}]})).reservation;
 const duplicate=await order(1,'PERSON',assigned.members[0]!.personId);
 await order(24,'ROOM_BLOCK');
 await logout(page);await reportLogin(page,'合成前台');
 await page.goto('/reports');await page.getByLabel('统计日期',{exact:true}).fill(today);await page.getByLabel('统计楼栋',{exact:true}).selectOption('');await page.getByRole('button',{name:'查询工作台统计',exact:true}).click();await expect(page.getByTestId('report-basis')).toContainText('全部楼栋');
 await page.getByTestId('metric-PEOPLE_PENDING_ARRIVAL').click();
 const key=`PEOPLE_PENDING_ARRIVAL:${assigned.members[0]!.personId}`,details=page.getByTestId('report-details'),row=details.locator(`[data-report-key="${key}"]`);
 for(let n=0;await row.count()===0&&n<100;n++){const next=details.getByRole('button',{name:'下一页统计明细',exact:true});if(!await next.isVisible()||!await next.isEnabled())break;await next.click();}
 await expect(row).toContainText('待分房');await expect(row.getByRole('link',{name:`核对订单 ${assigned.reference}`,exact:true})).toBeVisible();await expect(row.getByRole('link',{name:`核对订单 ${duplicate.reference}`,exact:true})).toBeVisible();
 await dashboard(page,building.id,today);await expect(dashboardMetric(page,'PEOPLE_PENDING_ARRIVAL').locator('.report-number')).toHaveText('2');await expect(page.getByTestId('unallocated-pending-note')).toContainText('未计入本楼');await expect(page.getByTestId('unallocated-pending-note')).toContainText('未登记');
 await openReportHelp(page,'人数统计口径');await expect(page.getByTestId('arrival-departure-basis')).toContainText('已经实际入住');await closeReportHelp(page,'人数统计口径');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await dashboard(page,empty.id,today);await expect(dashboardMetric(page,'ROOMS_TOTAL').locator('.report-number')).toHaveText('0');await expect(dashboardMetric(page,'PEOPLE_PENDING_ARRIVAL').locator('.report-number')).toHaveText('0');await expect(page.getByTestId('unallocated-pending-note')).toContainText('未登记');
 await expect(dashboardMetric(page,'ROOMS_TOTAL')).toHaveClass(/report-zero-row/);
});
