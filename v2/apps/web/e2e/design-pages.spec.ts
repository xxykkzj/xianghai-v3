import { frontPages, managementPages } from './fixtures/work-pages.js';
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

const housekeepingPages = [
    ['/tasks', '清扫与维修任务'],
    ['/rooms', '楼层房态'],
] as const;
const roles = [
    { name: '合成管理员', file: 'admin', pages: [...managementPages] },
    { name: '合成前台', file: 'front', pages: [...frontPages] },
    { name: '合成保洁', file: 'housekeeping', pages: [...housekeepingPages] },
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

for (const role of roles) {
    for (const size of sizes) {
        test(`IAM-02 ${role.name} ${size.width}px真实静态工作页、统一页头`, async ({ page }) => {
            test.skip(formalAccounts, 'Synthetic-role route matrix uses the normal fixture; account pages have a separate formal-account test.');
            test.setTimeout(60_000);
            const ready = trackReads(page);
            await page.setViewportSize({ width: size.width, height: size.height });
            await reportLogin(page, role.name);
            for (const [path, title] of role.pages) {
                await test.step(path, async () => {
                    await page.goto(path);
                    await expect(page.locator('.page-header h1')).toHaveText(title);
                    await ready();
                    await expectPageHeader(page, path, title);
                });
            }
        });
    }
}

async function inspectionFixture(page: Page) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const room = RoomResponseSchema.parse(await (await page.request.get('/api/rooms/40000000-0000-4000-8000-000000000001')).json()).room;
    const task = TaskResponseSchema.parse(await reportWrite(page, '/tasks', {
        roomId: room.id, expectedRoomVersion: room.version, type: 'INSPECTION', description: `合成设计巡房${suffix}`, closure: null,
    })).task;
    return { room, task };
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
    const approvals = ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?limit=100')).json()).approvals;
    const matching = approvals.filter(row => row.instanceReference === `synthetic-e2e-${test.info().project.name}-missing-gender`);
    expect(matching, 'Real seeded approval fixture exists').toHaveLength(1);
    return { reservation, person: person!, draft, unregistered, approval: matching[0]! };
}

for (const role of roles.filter(role => role.file !== 'admin')) {
    for (const size of sizes) {
        test(`IAM-02 ${role.name} ${size.width}px真实合成详情与草稿原URL页头`, async ({ page }) => {
            test.skip(formalAccounts, 'These business fixtures belong to the normal isolated e2e database.');
            test.setTimeout(60_000);
            const ready = trackReads(page);
            await page.setViewportSize({ width: size.width, height: size.height });
            await reportLogin(page);
            const { room, task } = await inspectionFixture(page);
            const fixture = role.file === 'housekeeping' ? null : await presentationFixture(page);
            await logout(page);
            await expect(page).toHaveURL(/\/login$/u);
            await reportLogin(page, role.name);
            const details: [string, string][] = [[`/tasks/${task.id}`, '任务详情']];
            if (fixture) {
                details.push(
                    [`/reservations/${fixture.reservation.id}`, '预订详情'],
                    [`/reservations/drafts/${fixture.draft.id}`, '新建预订'],
                    [`/reservations/unregistered/drafts/${fixture.unregistered.id}`, '无登记按房预订'],
                    [`/people/${fixture.person.personId}`, fixture.person.name],
                    [`/approvals/${fixture.approval.id}`, '审批详情'],
                    [`/room-lock-checkout/${room.id}`, '房间门锁核对与待办'],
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
        });
    }
}

for (const size of sizes) {
    test(`INV-01 ${size.width}px完整长说明以键盘打开、Escape关闭并回焦`, async ({ page }) => {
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

    test(`IAM-02 ${size.width}px正式账号管理和我的账号原URL页头`, async ({ page }) => {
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
        }
    });
}
