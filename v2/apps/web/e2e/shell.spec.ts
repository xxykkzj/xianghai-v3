import { shot, takingShots, testWithShots } from './helpers/shots.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { CardBatchResponseSchema, DraftResponseSchema, ReservationResponseSchema, RoomResponseSchema, TaskResponseSchema } from '@hms/contracts';
import { expectDashboardDetailsFit, reportLogin, reportWrite } from './helpers/reports.js';
import { accountMenu, logout } from './helpers/session.js';

const primary = ['房卡汇总', '入住历史', '房态与清扫', '更多'];
const business = [
    ['预订与分房', '/reservations'], ['住宿审批', '/approvals'], ['客档', '/people'],
    ['住宿统计', '/reports'], ['设备与桌位', '/devices'],
] as const;
const management = [
    ['房源维护', '/inventory'], ['团队类别', '/team-categories'], ['房卡失效时间', '/stay-settings'],
    ['导入旧房卡汇总', '/card-ledger/import'], ['员工与岗位', '/staff'], ['微信绑定', '/wechat-bindings'],
    ['黑名单', '/blacklists'], ['客档设置', '/people/settings'], ['通知中心', '/notifications'],
    ['通知设置', '/notification-settings'], ['审批设置', '/approval-settings'], ['操作审计', '/audit'], ['运行与恢复', '/operations'],
] as const;
const roles = [
    { name: '合成管理员', file: 'admin', entries: [...business, ...management], destination: management[3] },
    { name: '合成前台', file: 'front', entries: business, destination: business[0] },
] as const;

function workNav(page: Page) {
    return page.getByRole('navigation', { name: '工作导航', exact: true });
}

function mobileNav(page: Page) {
    return page.getByRole('navigation', { name: '手机导航', exact: true });
}

function moreNav(page: Page) {
    return page.getByRole('navigation', { name: '更多导航', exact: true });
}

function sectionTabs(page: Page) {
    return page.getByRole('navigation', { name: '同组导航', exact: true });
}

async function expectPrimary(nav: Locator) {
    await expect(nav).toBeVisible();
    await expect(nav.locator(':scope > a, :scope > button')).toHaveText(primary);
}

async function expectMore(page: Page, entries: readonly (readonly [string, string])[]) {
    const drawer = moreNav(page);
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('link')).toHaveCount(entries.length);
    for (const [label, path] of entries) {
        await expect(drawer.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', path);
    }
    await expect(drawer.getByRole('link', { name: '房卡清单', exact: true })).toHaveCount(0);
}

async function expectNoOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function checkReportTabs(page: Page, role: string, size: string) {
    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: '住宿统计', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '当日概况', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('metric-ROOMS_TOTAL')).toBeVisible();
    await expect(page.getByTestId('usage-report')).toHaveCount(0);
    await expectDashboardDetailsFit(page);
    await expectNoOverflow(page);
    await shot(page, `${role}-${size}-reports-today.png`);
    const usage = page.getByRole('tab', { name: '区间统计', exact: true });
    await page.getByRole('tab', { name: '当日概况', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(usage).toBeFocused();
    await expect(usage).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('usage-basis')).toBeVisible();
    await expect(page.getByTestId('dashboard-report')).toHaveCount(0);
    await expectNoOverflow(page);
    await shot(page, `${role}-${size}-reports-usage.png`);
}

async function roomFixture(page: Page) {
    await page.getByLabel('楼栋', { exact: true }).selectOption('10000000-0000-4000-8000-000000000001');
    await page.getByLabel('楼层', { exact: true }).selectOption('20000000-0000-4000-8000-000000000001');
    await expect(page.getByTestId('current-floor')).toContainText('1层');
    await expect(page.getByRole('button', { name: /A101/ })).toBeVisible();
}

for (const role of roles) {
    testWithShots(`IAM-02 LED-03 ${role.name}桌面四入口、二级导航和更多`, async ({ page }) => {
        test.setTimeout(60_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        await reportLogin(page, role.name);
        const nav = workNav(page);
        await expectPrimary(nav);
        await expect(mobileNav(page)).toBeHidden();
        expect((await page.locator('.workspace-topbar').boundingBox())?.height).toBe(56);
        expect((await page.locator('.synthetic-banner').boundingBox())?.height).toBe(24);
        expect((await page.locator('.workspace-sidebar').boundingBox())?.width).toBe(220);
        await expect(page.locator('.workspace-footer')).toHaveCount(0);
        await expect(nav.getByRole('link', { name: '房卡汇总', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('today-summary').locator('.kpi-item')).toHaveCount(6);
        await expect(page.getByTestId('frontdesk-worklist')).toBeVisible();
        await expect(sectionTabs(page).getByRole('link')).toHaveText(['房卡汇总', '房卡清单']);

        const batchIds = [];
        for (const number of [1, 2, 3]) {
            const { batch } = CardBatchResponseSchema.parse(await reportWrite(page, '/card-batches', {
                recipientName: '合成首屏领卡人 ' + role.file + '-' + number, purpose: 'VISITOR', cardCount: 1, expiresOn: '2099-12-31',
            }));
            batchIds.push(batch.id);
        }
        await page.reload();
        const ledger = page.getByTestId('card-ledger');
        const columns = ledger.locator('.el-table__header-wrapper');
        await expect(columns.getByRole('columnheader', { name: '领卡人', exact: true })).toBeVisible();
        for (const item of [
            page.getByTestId('home-greeting'), ledger.getByRole('button', { name: '登记房卡', exact: true }),
            columns, ...batchIds.map(id => ledger.getByTestId('ledger-batch-' + id)),
        ]) {
            await expect(item).toBeVisible();
            await expect.poll(async () => {
                const area = await item.boundingBox();
                return !!area && area.y >= 80 && area.y + area.height <= 900;
            }).toBe(true);
        }
        await shot(page, `${role.file}-desktop-ledger.png`);

        await sectionTabs(page).getByRole('link', { name: '房卡清单', exact: true }).click();
        await expect(page).toHaveURL(/\/key-cards$/);
        await expect(nav.getByRole('link', { name: '房卡汇总', exact: true })).toHaveAttribute('aria-current', 'true');
        await nav.getByRole('link', { name: '入住历史', exact: true }).click();
        await expect(page).toHaveURL(/\/history$/);
        await expect(page.getByRole('heading', { name: '入住历史查询', exact: true })).toBeVisible();
        await nav.getByRole('link', { name: '房态与清扫', exact: true }).click();
        await expect(page).toHaveURL(/\/rooms$/);
        await roomFixture(page);
        await expect(sectionTabs(page).getByRole('link')).toHaveText(['房态', '清扫与维修']);
        await expectNoOverflow(page);
        await shot(page, `${role.file}-desktop-rooms.png`);
        await nav.getByRole('link', { name: '房卡汇总', exact: true }).click();
        await expect(page.getByTestId('card-ledger')).toBeVisible();

        const more = nav.getByRole('button', { name: '更多', exact: true });
        await more.click();
        await expectMore(page, role.entries);
        await shot(page, `${role.file}-desktop-more.png`);
        await moreNav(page).getByRole('link', { name: role.destination[0], exact: true }).click();
        await expect(page).toHaveURL(new URL(role.destination[1], 'http://127.0.0.1:5173').href);
        await expect(moreNav(page)).toBeHidden();
        await expect(more).toHaveAttribute('aria-current', 'true');
        await page.goBack();
        await expect(page.getByTestId('card-ledger')).toBeVisible();
        if (role.file === 'front' || takingShots()) await checkReportTabs(page, role.file, 'desktop');
    });

    testWithShots(`IAM-02 LED-03 ${role.name}360px 底栏不重叠、更多按权限筛选`, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 844 });
        await reportLogin(page, role.name);
        const nav = mobileNav(page);
        await expectPrimary(nav);
        await expect(workNav(page)).toBeHidden();
        await expect(nav.getByRole('link', { name: '房卡汇总', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('today-summary').locator('.kpi-item')).toHaveCount(6);
        await expectNoOverflow(page);
        await expect.poll(() => nav.locator('.mobile-tab').evaluateAll(tabs => tabs.every(tab => {
            const text = tab.querySelector('span')?.getBoundingClientRect();
            const slot = tab.getBoundingClientRect();
            return text && text.left >= slot.left && text.right <= slot.right && text.height <= 16;
        }))).toBe(true);
        await shot(page, `${role.file}-mobile-ledger.png`);

        const more = nav.getByRole('button', { name: '更多', exact: true });
        await more.click();
        await expectMore(page, role.entries);
        await expect(page.locator('.el-overlay').filter({ has: moreNav(page) })).toHaveCSS('position', 'fixed');
        await expect(page.locator('.el-drawer.btt')).toHaveCSS('transform', 'none');
        await shot(page, `${role.file}-mobile-more.png`);
        await page.keyboard.press('Escape');
        await expect(moreNav(page)).toBeHidden();
        await expect(more).toBeFocused();
        await more.click();
        await moreNav(page).getByRole('link', { name: role.destination[0], exact: true }).click();
        await expect(page).toHaveURL(new URL(role.destination[1], 'http://127.0.0.1:5173').href);
        await expect(moreNav(page)).toBeHidden();
        await expect(more).toHaveAttribute('aria-current', 'true');

        await nav.getByRole('link', { name: '入住历史', exact: true }).click();
        await expect(page.getByRole('heading', { name: '入住历史查询', exact: true })).toBeVisible();
        await nav.getByRole('link', { name: '房态与清扫', exact: true }).click();
        await expect(page).toHaveURL(/\/rooms$/);
        await roomFixture(page);
        await expectNoOverflow(page);
        await shot(page, `${role.file}-mobile-rooms.png`);
        await sectionTabs(page).getByRole('link', { name: '清扫与维修', exact: true }).click();
        await expect(page).toHaveURL(/\/tasks$/);
        await expect(nav.getByRole('link', { name: '房态与清扫', exact: true })).toHaveAttribute('aria-current', 'true');
        await nav.getByRole('link', { name: '房卡汇总', exact: true }).click();
        await expect(page.getByTestId('card-ledger')).toBeVisible();
        if (role.file === 'front' || takingShots()) await checkReportTabs(page, role.file, 'mobile');
    });
}

test('IAM-02 平板保留一级入口，跨到手机时关闭更多抽屉', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await reportLogin(page);
    await expectPrimary(workNav(page));
    await expect(mobileNav(page)).toBeHidden();
    await workNav(page).getByRole('link', { name: '入住历史', exact: true }).click();
    await expect(page).toHaveURL(/\/history$/);
    await workNav(page).getByRole('button', { name: '更多', exact: true }).click();
    await expect(moreNav(page)).toBeVisible();
    await page.setViewportSize({ width: 767, height: 844 });
    await expect(moreNav(page)).toBeHidden();
    await expect(workNav(page)).toBeHidden();
    await expectPrimary(mobileNav(page));
    await expectNoOverflow(page);
});

test('IAM-02 真实合成订单、任务详情和客档设置高亮所属入口', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await reportLogin(page);
    const draftId = crypto.randomUUID();
    const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, {
        expectedVersion: 0,
        payload: {
            source: 'FRONT_DESK', mode: 'PERSON', during: { from: '2099-12-01', to: '2099-12-03' },
            contact: null, referrer: null, remarks: '合成导航验收',
            members: [{ id: crypto.randomUUID(), personId: null, name: '合成导航来客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }],
        },
    }, 'PUT')).draft;
    const reservation = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', { draftId, draftVersion: draft.version })).reservation;
    await page.goto(`/reservations/${reservation.id}`);
    await expect(page.getByRole('heading', { name: '住宿办理', exact: true })).toBeVisible();
    const more = workNav(page).getByRole('button', { name: '更多', exact: true });
    await expect(more).toHaveAttribute('aria-current', 'true');
    await more.click();
    await expect(moreNav(page).getByRole('link', { name: '预订与分房', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Escape');
    await expect(moreNav(page)).toBeHidden();
    const room = RoomResponseSchema.parse(await (await page.request.get('/api/rooms/40000000-0000-4000-8000-000000000001')).json()).room;
    const task = TaskResponseSchema.parse(await reportWrite(page, '/tasks', {
        roomId: room.id, expectedRoomVersion: room.version, type: 'INSPECTION', description: '合成导航巡房', closure: null,
    })).task;
    await page.goto(`/tasks/${task.id}`);
    await expect(page.getByRole('heading', { name: '任务详情', exact: true })).toBeVisible();
    await expect(workNav(page).getByRole('link', { name: '房态与清扫', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('navigation', { name: '同组导航', exact: true }).getByRole('link', { name: '清扫与维修', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.goto('/people/settings');
    await more.click();
    await expect(moreNav(page).getByRole('link', { name: '客档设置', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(moreNav(page).getByRole('link', { name: '客档', exact: true })).not.toHaveAttribute('aria-current', 'page');
});

test('IAM-04：账号菜单可用键盘开关和退出，服务器会话失效', async ({ page }) => {
    await reportLogin(page, '合成前台');
    const trigger = accountMenu(page);
    await trigger.focus();
    await page.keyboard.press('Enter');
    const exit = page.getByRole('button', { name: '退出登录', exact: true });
    await expect(exit).toBeVisible();
    await expect(page.getByRole('link', { name: '我的账号', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(exit).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(exit).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '我的账号', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(exit).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/login$/);
    await expect(trigger).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
    await page.goto('/staff');
    await expect(page.getByRole('heading', { name: '欢迎来到香海禅寺' })).toBeVisible();
    expect((await page.request.get('/api/session')).status()).toBe(401);
});

test('INV-G INV-H：账号菜单退出丢响应仍用原幂等键核对', async ({ page }) => {
    await reportLogin(page);
    const keys: string[] = [];
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/logout') {
            keys.push(request.headers()['idempotency-key'] ?? '');
        }
    });
    await page.route('**/api/logout', async route => {
        await route.fetch();
        await route.abort('connectionfailed');
    }, { times: 1 });
    await logout(page);
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await expect(accountMenu(page)).toBeVisible();
    await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect((await page.request.get('/api/session')).status()).toBe(401);
});
