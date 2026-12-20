import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page, type Request as BrowserRequest } from '@playwright/test';
import {
    ApprovalsResponseSchema,
    DraftResponseSchema,
    ReservationResponseSchema,
    RoomResponseSchema,
    TaskResponseSchema,
} from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';
import { expectSignedIn, logout } from './helpers/session.js';

const formalAccounts = process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true';

// Expectations are written out rather than derived from navigation.ts; the router inventory test below catches forgotten pages.
const frontPages = [
    ['/reservations', '预订与分房'],
    ['/approvals', '住宿审批'],
    ['/key-cards', '房卡清单'],
    ['/devices', '设备与桌位'],
    ['/device-commands/new', '读取房卡'],
    ['/rooms', '楼层房态'],
    ['/tasks', '清扫与维修任务'],
    ['/people', '客档'],
    ['/people/new', '建立客档'],
    ['/reports', '住宿统计'],
] as const;
const managementPages = [
    ['/inventory', '房源维护'],
    ['/inventory/import', '校验后再导入'],
    ['/team-categories', '团队类别'],
    ['/stay-settings', '住宿规则'],
    ['/staff', '员工与岗位'],
    ['/wechat-bindings', '微信绑定'],
    ['/notifications', '通知中心'],
    ['/notification-settings', '通知接收人与模板'],
    ['/approval-settings', '审批映射与补漏'],
    ['/people/settings', '资料保留与密钥轮换'],
    ['/audit', '操作审计'],
    ['/operations', '运行与恢复'],
    ['/blacklists', '黑名单'],
    ['/blacklists/import', '导入黑名单'],
    ['/card-ledger/import', '导入旧房卡汇总'],
] as const;
const housekeepingPages = [
    ['/tasks', '清扫与维修任务'],
    ['/rooms', '楼层房态'],
] as const;
const roles = [
    { name: '合成管理员', file: 'admin', pages: [...frontPages, ...managementPages], screenshots: ['/inventory', '/staff', '/reports', '/card-ledger/import'] },
    { name: '合成前台', file: 'front', pages: [...frontPages], screenshots: ['/reservations', '/rooms'] },
    { name: '合成保洁', file: 'housekeeping', pages: [...housekeepingPages], screenshots: ['/tasks', '/rooms'] },
] as const;
const sizes = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'mobile', width: 390, height: 844 },
] as const;

function trackReads(page: Page) {
    const pending = new Set<BrowserRequest>();
    page.on('request', request => {
        if (request.method() === 'GET' && new URL(request.url()).pathname.startsWith('/api/')) pending.add(request);
    });
    const finish = (request: BrowserRequest) => pending.delete(request);
    page.on('requestfinished', finish);
    page.on('requestfailed', finish);
    // Chromium can discard aborted fetches from the previous document without a
    // finish event. The next committed document owns a fresh set of reads.
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) pending.clear(); });
    return async () => {
        await expect.poll(() => [...pending].map(request => new URL(request.url()).pathname).sort(), {
            message: 'Real API reads finished before checking the rendered page',
        }).toEqual([]);
        await expect(page.locator('.outcome-notice .outcome-detail')).toHaveCount(0);
    };
}

async function expectPageHeader(page: Page, path: string, title: string) {
    await expect(page).toHaveURL(new URL(path, 'http://127.0.0.1:5173').href);
    const main = page.locator('#main-content');
    const heading = main.getByRole('heading', { level: 1, name: title, exact: true });
    await expect(heading).toBeVisible();
    await expect(main.locator('h1')).toHaveCount(1);
    await expect(main.locator('.page-header')).toHaveCount(1);
    await expect(main.locator('.page-header h1')).toHaveText(title);
    await expect(main.locator('.eyebrow')).toHaveCount(0);
    const topbar = await page.locator('.workspace-topbar').boundingBox();
    const titleBox = await heading.boundingBox();
    if (!topbar || !titleBox) throw new Error(`Missing title geometry at ${path}`);
    // Measured from the topbar's lower edge to the title text's upper edge.
    const offset = titleBox.y - (topbar.y + topbar.height);
    expect(offset, `${path}: title starts ${offset}px below topbar`).toBeGreaterThanOrEqual(0);
    expect(offset, `${path}: title starts ${offset}px below topbar`).toBeLessThanOrEqual(100);
    const descriptions = await main.locator('.page-header-description').allTextContents();
    for (const description of descriptions) {
        expect(Array.from(description.trim()).length, `${path}: visible header explanation`).toBeLessThanOrEqual(40);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path}: no page overflow`).toBe(true);
}

async function screenshot(page: Page, filename: string) {
    const directory = process.env['HMS026_SCREENSHOT_DIR'];
    if (!directory || test.info().project.name !== 'chromium') return;
    await mkdir(directory, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(directory, filename), fullPage: true, animations: 'disabled' });
}

test('静态工作页验收清单覆盖当前原始路由', async () => {
    const source = await readFile(new URL('../src/router.ts', import.meta.url), 'utf8');
    const omitted = new Set(['/', '/login', '/auth/dingtalk/callback', '/forbidden', '/:pathMatch(.*)*']);
    const paths = [...source.matchAll(/\{ path: '([^']+)'/gu)]
        .map(match => match[1]!)
        .map(path => path.replace(/\/:id\?$/u, ''))
        .filter(path => !omitted.has(path) && !path.includes(':'));
    expect(paths.sort()).toEqual([
        ...frontPages.map(page => page[0]), ...managementPages.map(page => page[0]),
        '/my', '/accounts', '/device-move-preparations/new',
    ].sort());
});

for (const role of roles) {
    for (const size of sizes) {
        test(`${role.name} ${size.width}px真实静态工作页、统一页头和截图`, async ({ page }) => {
            test.skip(formalAccounts, 'Synthetic-role route matrix uses the normal fixture; account pages have a separate formal-account test.');
            test.setTimeout(120_000);
            const ready = trackReads(page);
            await page.setViewportSize({ width: size.width, height: size.height });
            await reportLogin(page, role.name);
            for (const [path, title] of role.pages) {
                await test.step(path, async () => {
                    await page.goto(path);
                    await expect(page.locator('.page-header h1')).toHaveText(title);
                    await ready();
                    await expectPageHeader(page, path, title);
                    if ((role.screenshots as readonly string[]).includes(path)) {
                        await screenshot(page, `${role.file}-${size.name}-${path.slice(1).replaceAll('/', '-')}.png`);
                    }
                });
            }
        });
    }
}

async function presentationFixture(page: Page) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const payload = {
        source: 'FRONT_DESK', mode: 'PERSON', during: { from: '2099-12-01', to: '2099-12-03' },
        contact: null, referrer: null, remarks: '合成设计基础验收',
        members: [{ id: crypto.randomUUID(), personId: null, name: `合成设计来客${suffix}`, gender: 'MALE', phone: null, document: { action: 'CLEAR' } }],
    };
    const orderDraftId = crypto.randomUUID();
    const orderDraft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${orderDraftId}`, {
        expectedVersion: 0, payload,
    }, 'PUT')).draft;
    const reservation = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', {
        draftId: orderDraftId, draftVersion: orderDraft.version,
    })).reservation;
    const person = reservation.members[0];
    expect(person?.personId).toBeTruthy();
    const draftId = crypto.randomUUID();
    const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, {
        expectedVersion: 0, payload: { ...payload, members: payload.members.map(member => ({ ...member, id: crypto.randomUUID() })) },
    }, 'PUT')).draft;
    const unregisteredId = crypto.randomUUID();
    const unregistered = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${unregisteredId}`, {
        expectedVersion: 0, payload: { ...payload, mode: 'ROOM_BLOCK', members: [] },
    }, 'PUT')).draft;
    const room = RoomResponseSchema.parse(await (await page.request.get('/api/rooms/40000000-0000-4000-8000-000000000001')).json()).room;
    const task = TaskResponseSchema.parse(await reportWrite(page, '/tasks', {
        roomId: room.id, expectedRoomVersion: room.version, type: 'INSPECTION', description: `合成设计巡房${suffix}`, closure: null,
    })).task;
    const approvals = ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?limit=100')).json()).approvals;
    const matching = approvals.filter(row => row.instanceReference === `synthetic-e2e-${test.info().project.name}-missing-gender`);
    expect(matching, 'Real seeded approval fixture exists').toHaveLength(1);
    return { reservation, person: person!, draft, unregistered, room, task, approval: matching[0]! };
}

for (const role of roles) {
    for (const size of sizes) {
        test(`${role.name} ${size.width}px真实合成详情与草稿原URL页头`, async ({ page }) => {
            test.skip(formalAccounts, 'These business fixtures belong to the normal isolated e2e database.');
            test.setTimeout(90_000);
            const ready = trackReads(page);
            await page.setViewportSize({ width: size.width, height: size.height });
            await reportLogin(page);
            const fixture = await presentationFixture(page);
            if (role.file !== 'admin') {
                await logout(page);
                await expect(page).toHaveURL(/\/login$/u);
                await reportLogin(page, role.name);
            }
            const details: [string, string][] = [[`/tasks/${fixture.task.id}`, '任务详情']];
            if (role.file !== 'housekeeping') {
                details.push(
                    [`/reservations/${fixture.reservation.id}`, '预订详情'],
                    [`/reservations/drafts/${fixture.draft.id}`, '新建预订'],
                    [`/reservations/unregistered/drafts/${fixture.unregistered.id}`, '无登记按房预订'],
                    [`/people/${fixture.person.personId}`, fixture.person.name],
                    [`/approvals/${fixture.approval.id}`, '审批详情'],
                    [`/room-lock-checkout/${fixture.room.id}`, '房间门锁核对与待办'],
                );
            }
            for (const [path, title] of details) {
                await test.step(path, async () => {
                    await page.goto(path);
                    await expect(page.locator('.page-header h1')).toHaveText(title);
                    await ready();
                    await expectPageHeader(page, path, title);
                });
            }
            test.info().annotations.push({
                type: 'device-coverage',
                description: 'design-devices.spec.ts separately accepts DeviceCommandView, DeviceMoveCreateView and DeviceMovePreparationView at 1440/390px with persisted in-house stays, a READY synthetic bridge and successful physical-card results. No missing-record UUID is counted as successful coverage.',
            });
        });
    }
}

for (const size of sizes) {
    test(`${size.width}px完整长说明以键盘打开、Escape关闭并回焦`, async ({ page }) => {
        test.skip(formalAccounts, 'Normal synthetic-role fixture.');
        const ready = trackReads(page);
        await page.setViewportSize({ width: size.width, height: size.height });
        await reportLogin(page);
        await page.goto('/inventory');
        await ready();
        const trigger = page.getByRole('button', { name: '房源维护说明', exact: true });
        await trigger.focus();
        await expect(trigger).toBeFocused();
        await page.keyboard.press('Enter');
        const popover = page.locator('.help-tip-popover:visible');
        await expect(popover).toBeVisible();
        await expect(popover.locator('.help-tip-content')).toHaveText('按楼栋维护楼层、房型与逐床编号。归档保留历史；存在有效关联时会说明原因并拒绝。归档后的名称或房号可用于新建，新建对象有独立编号，不继承旧床位与历史。');
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await page.keyboard.press('Escape');
        await expect(popover).toHaveCount(0);
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await expect(trigger).toBeFocused();
    });

    test(`${size.width}px正式账号管理和我的账号原URL页头`, async ({ page }) => {
        test.skip(!formalAccounts, 'Run with V2_TEST_FORMAL_ACCOUNTS=true against the dedicated formal-account fixture.');
        const ready = trackReads(page);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto('/login');
        await page.getByLabel('账号', { exact: true }).fill('synthetic-formal-admin');
        await page.getByLabel('密码', { exact: true }).fill('Synthetic-browser-formal-021');
        await page.getByRole('button', { name: '登录客房系统', exact: true }).click();
        await expectSignedIn(page);
        for (const [path, title] of [['/accounts', '账号管理'], ['/my', '我的']] as const) {
            await page.goto(path);
            await expect(page.locator('.page-header h1')).toHaveText(title);
            await ready();
            await expectPageHeader(page, path, title);
            await screenshot(page, `formal-admin-${size.name}-${path.slice(1)}.png`);
        }
    });
}
