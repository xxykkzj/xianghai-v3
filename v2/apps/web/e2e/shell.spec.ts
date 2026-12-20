import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { CardBatchResponseSchema, DraftResponseSchema, ReservationResponseSchema, RoomResponseSchema, TaskResponseSchema } from '@hms/contracts';
import { expectDashboardDetailsFit, reportLogin, reportWrite } from './helpers/reports.js';
import { accountMenu, logout } from './helpers/session.js';

// Expectations are written out here rather than imported from navigation.ts.
const today = [['今日', '/']] as const;
const stay = [
    ['预订与分房', '/reservations'], ['住宿审批', '/approvals'],
    ['房卡清单', '/key-cards'], ['设备与桌位', '/devices'],
] as const;
const rooms = [['房态', '/rooms'], ['清扫与维修', '/tasks']] as const;
const people = [['客档', '/people'], ['黑名单', '/blacklists']] as const;
const reports = [['住宿统计', '/reports']] as const;
const ledgerImport = ['导入旧房卡汇总', '/card-ledger/import'] as const;
const management = [
    ['房源维护', '/inventory'], ['团队类别', '/team-categories'], ['房卡失效时间', '/stay-settings'],
    ['员工与岗位', '/staff'], ['微信绑定', '/wechat-bindings'],
    ['通知中心', '/notifications'], ['通知设置', '/notification-settings'],
    ['审批设置', '/approval-settings'], ['客档设置', '/people/settings'],
    ['操作审计', '/audit'], ['运行与恢复', '/operations'], ledgerImport,
] as const;
const roles = [
    {
        name: '合成管理员', file: 'admin', groups: ['住宿', '房态与保洁', '客档', '管理'],
        links: [...today, ...stay, ...rooms, ...people, ...reports, ...management],
        mobile: ['今日', '住宿', '房态', '统计', '更多'], more: ledgerImport[0], morePath: ledgerImport[1],
    },
    {
        name: '合成前台', file: 'front', groups: ['住宿', '房态与保洁'],
        links: [...today, ...stay, ...rooms, people[0], ...reports],
        mobile: ['今日', '住宿', '房态', '客档', '更多'], more: '设备与桌位', morePath: '/devices',
    },
    {
        name: '合成保洁', file: 'housekeeping', groups: ['房态与保洁'], links: [...today, ...rooms],
        mobile: ['今日', '任务', '房态'], more: null, morePath: null,
    },
] as const;

function workNav(page: Page) {
    return page.getByRole('navigation', { name: '工作导航', exact: true });
}

async function screenshot(page: Page, filename: string, fullPage = true) {
    const directory = process.env['HMS024_SCREENSHOT_DIR'];
    if (!directory || test.info().project.name !== 'chromium') return;
    await mkdir(directory, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(directory, filename), fullPage, animations: 'disabled' });
}

async function expectNoOverflow(page: Page) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function reportScreenshots(page: Page, role: string, size: string) {
    await page.goto('/reports');
    await expect(page.getByRole('heading', { name: '住宿统计', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '当日概况', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('metric-ROOMS_TOTAL')).toBeVisible();
    await expect(page.getByTestId('usage-report')).toHaveCount(0);
    await expectDashboardDetailsFit(page);
    await expectNoOverflow(page);
    await screenshot(page, `${role}-${size}-reports-today.png`);
    const usage = page.getByRole('tab', { name: '区间统计', exact: true });
    await page.getByRole('tab', { name: '当日概况', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(usage).toBeFocused();
    await expect(usage).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('usage-basis')).toBeVisible();
    await expect(page.getByTestId('dashboard-report')).toHaveCount(0);
    await expectNoOverflow(page);
    await screenshot(page, `${role}-${size}-reports-usage.png`);
}

async function roomFixture(page: Page) {
    await page.getByLabel('楼栋', { exact: true }).selectOption('10000000-0000-4000-8000-000000000001');
    await page.getByLabel('楼层', { exact: true }).selectOption('20000000-0000-4000-8000-000000000001');
    await expect(page.getByTestId('current-floor')).toContainText('1层');
    await expect(page.getByRole('button', { name: /A101/ })).toBeVisible();
}

for (const role of roles) {
    test(`${role.name}桌面分组入口、原 URL 与房态`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        await reportLogin(page, role.name);
        const nav = workNav(page);
        await expect(nav).toBeVisible();
        expect((await page.locator('.workspace-topbar').boundingBox())?.height).toBe(56);
        expect((await page.locator('.synthetic-banner').boundingBox())?.height).toBe(24);
        expect((await page.locator('.workspace-sidebar').boundingBox())?.width).toBe(220);
        await expect(page.locator('.workspace-footer')).toHaveCount(0);
        await expect(nav.getByRole('heading', { level: 2 })).toHaveText([...role.groups]);
        await expect(nav.getByRole('link')).toHaveCount(role.links.length);
        for (const [label, path] of role.links) {
            await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', path);
        }
        if (role.file === 'admin') {
            const managementMore = nav.locator('section.nav-group[aria-label="管理"] > section.nav-subgroup')
                .filter({ has: page.getByRole('heading', { level: 3, name: '更多', exact: true }) });
            await expect(managementMore.getByRole('link', { name: ledgerImport[0], exact: true })).toHaveAttribute('href', ledgerImport[1]);
        }
        await expect(page.getByRole('navigation', { name: '手机导航', exact: true })).toBeHidden();
        await expect(nav.getByRole('link', { name: '今日', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.getByRole('heading', { name: `${role.name}，您好`, exact: true })).toBeVisible();
        if (role.file !== 'housekeeping') {
            await expect(page.getByTestId('today-summary')).toBeVisible();
            await expect(page.getByTestId('frontdesk-worklist')).toBeVisible();
            await expect(page.getByTestId('today-summary').locator('.kpi-item')).toHaveCount(6);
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
            const firstScreen = [
                page.getByTestId('home-greeting'),
                ledger.getByRole('button', { name: '登记房卡', exact: true }),
                columns,
                ...batchIds.map(id => ledger.getByTestId('ledger-batch-' + id)),
            ];
            for (const item of firstScreen) {
                await expect(item).toBeVisible();
                await expect.poll(async () => {
                    const area = await item.boundingBox();
                    return !!area && area.y >= 80 && area.y + area.height <= 900;
                }, { message: '问候、登记按钮、台账表头和前三条合成批次应在 900px 首屏内' }).toBe(true);
            }
        } else await expect(page.getByTestId('housekeeping-home')).toBeVisible();
        await screenshot(page, `${role.file}-desktop-home.png`);
        for (const [, path] of role.links) {
            await page.goto(path);
            await expect(page).toHaveURL(new URL(path, 'http://127.0.0.1:5173').href);
            await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute('href', path);
            await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面' })).toHaveCount(0);
        }
        await page.goto('/rooms');
        await roomFixture(page);
        await expect(page.getByRole('navigation', { name: '同组导航', exact: true }).getByRole('link')).toHaveText(['房态', '清扫与维修']);
        await expectNoOverflow(page);
        await screenshot(page, `${role.file}-desktop-rooms.png`);
        if (role.file !== 'housekeeping') await reportScreenshots(page, role.file, 'desktop');
    });

    test(`${role.name}390px底栏、更多入口与房态`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await reportLogin(page, role.name);
        const nav = page.getByRole('navigation', { name: '手机导航', exact: true });
        await expect(nav).toBeVisible();
        await expect(workNav(page)).toBeHidden();
        await expect(nav.locator('a, button')).toHaveText([...role.mobile]);
        await expect(nav.getByRole('link', { name: ledgerImport[0], exact: true })).toHaveCount(0);
        await expect(nav.getByRole('link', { name: '今日', exact: true })).toHaveAttribute('aria-current', 'page');
        if (role.file !== 'housekeeping') {
            await expect(page.getByTestId('today-summary').locator('.kpi-item')).toHaveCount(6);
            await expect(page.getByTestId('frontdesk-worklist')).toBeVisible();
        } else await expect(page.getByTestId('housekeeping-home')).toBeVisible();
        await expectNoOverflow(page);
        await screenshot(page, `${role.file}-mobile-home.png`);
        if (role.more) {
            const more = nav.getByRole('button', { name: '更多', exact: true });
            await more.click();
            const drawerNav = page.getByRole('navigation', { name: '更多导航', exact: true });
            await expect(drawerNav).toBeVisible();
            await expect(page.locator('.el-overlay').filter({ has: drawerNav })).toHaveCSS('position', 'fixed');
            await expect(drawerNav.getByRole('link')).toHaveCount(role.links.length);
            await expect(drawerNav.getByRole('link', { name: role.more, exact: true })).toBeVisible();
            await expect(page.locator('.el-drawer.btt')).toHaveCSS('transform', 'none');
            await screenshot(page, `${role.file}-mobile-more.png`, false);
            await page.keyboard.press('Escape');
            await expect(drawerNav).toBeHidden();
            await expect(more).toBeFocused();
            await more.click();
            await drawerNav.getByRole('link', { name: role.more, exact: true }).click();
            await expect(page).toHaveURL(new URL(role.morePath, 'http://127.0.0.1:5173').href);
            await expect(drawerNav).toBeHidden();
        } else {
            await expect(page.getByRole('button', { name: '更多', exact: true })).toHaveCount(0);
            await nav.getByRole('link', { name: '任务', exact: true }).click();
            await expect(page).toHaveURL(/\/tasks$/);
        }
        await nav.getByRole('link', { name: '房态', exact: true }).click();
        await expect(page).toHaveURL(/\/rooms$/);
        await roomFixture(page);
        await expect(nav.getByRole('link', { name: '房态', exact: true })).toHaveAttribute('aria-current', 'page');
        const tabs = page.getByRole('navigation', { name: '同组导航', exact: true });
        await expect(tabs.getByRole('link', { name: '房态', exact: true })).toHaveAttribute('aria-current', 'page');
        await expectNoOverflow(page);
        await screenshot(page, `${role.file}-mobile-rooms.png`);
        await tabs.getByRole('link', { name: '清扫与维修', exact: true }).click();
        await expect(page).toHaveURL(/\/tasks$/);
        if (role.file !== 'housekeeping') await reportScreenshots(page, role.file, 'mobile');
    });
}

test('768–1199px菜单抽屉可导航，断点恢复桌面或手机入口', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await reportLogin(page);
    const open = page.getByRole('button', { name: '打开工作导航', exact: true });
    await expect(open).toBeVisible();
    await expect(workNav(page)).toBeHidden();
    await open.click();
    await expect(workNav(page)).toBeVisible();
    await workNav(page).getByRole('link', { name: '房卡失效时间', exact: true }).click();
    await expect(page).toHaveURL(/\/stay-settings$/);
    await expect(workNav(page)).toBeHidden();
    await page.setViewportSize({ width: 1199, height: 900 });
    await expect(open).toBeVisible();
    await open.click();
    await page.keyboard.press('Escape');
    await expect(workNav(page)).toBeHidden();
    await expect(open).toBeFocused();
    await open.click();
    const mask = page.locator('.el-overlay').filter({ has: workNav(page) });
    await expect(mask).toHaveCSS('position', 'fixed');
    await mask.click({ position: { x: 700, y: 24 } });
    await expect(workNav(page)).toBeHidden();
    // Element Plus preserves pointer focus; Escape focus return is checked above.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(workNav(page)).toBeVisible();
    await expect(open).toBeHidden();
    await page.setViewportSize({ width: 767, height: 844 });
    await expect(workNav(page)).toBeHidden();
    await expect(page.getByRole('navigation', { name: '手机导航', exact: true })).toBeVisible();
    await expectNoOverflow(page);
});

test('真实合成订单、任务详情和客档设置高亮所属入口', async ({ page }) => {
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
    await expect(workNav(page).getByRole('link', { name: '预订与分房', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('navigation', { name: '同组导航', exact: true }).getByRole('link', { name: '预订与分房', exact: true })).toHaveAttribute('aria-current', 'page');
    const room = RoomResponseSchema.parse(await (await page.request.get('/api/rooms/40000000-0000-4000-8000-000000000001')).json()).room;
    const task = TaskResponseSchema.parse(await reportWrite(page, '/tasks', {
        roomId: room.id, expectedRoomVersion: room.version, type: 'INSPECTION', description: '合成导航巡房', closure: null,
    })).task;
    await page.goto(`/tasks/${task.id}`);
    await expect(page.getByRole('heading', { name: '任务详情', exact: true })).toBeVisible();
    await expect(workNav(page).getByRole('link', { name: '清扫与维修', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('navigation', { name: '同组导航', exact: true }).getByRole('link', { name: '清扫与维修', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.goto('/people/settings');
    await expect(workNav(page).getByRole('link', { name: '客档设置', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(workNav(page).getByRole('link', { name: '客档', exact: true })).not.toHaveAttribute('aria-current', 'page');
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
