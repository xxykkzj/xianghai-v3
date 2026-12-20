import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { written } from './command-fixtures.js';
import { deviceMoveFixture } from './device-move-fixtures.js';
import { riskLatest } from './card-risk-fixtures.js';
import { reportLogin } from './helpers/reports.js';

const sizes = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'mobile', width: 390, height: 844 },
] as const;

async function expectDeviceHeader(page: Page, url: string, title: string) {
    await expect(page).toHaveURL(url);
    const main = page.locator('#main-content');
    const heading = main.getByRole('heading', { level: 1, name: title, exact: true });
    await expect(heading).toBeVisible();
    await expect(main.locator('h1')).toHaveCount(1);
    await expect(main.locator('.page-header')).toHaveCount(1);
    await expect(main.locator('.page-header h1')).toHaveText(title);
    await expect(main.locator('.eyebrow')).toHaveCount(0);
    await expect(main.locator('.outcome-notice .outcome-detail')).toHaveCount(0);
    await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
    const topbar = await page.locator('.workspace-topbar').boundingBox();
    const titleBox = await heading.boundingBox();
    if (!topbar || !titleBox) throw new Error(`Missing loaded device-page geometry at ${url}`);
    const titleOffset = titleBox.y - (topbar.y + topbar.height);
    expect(titleOffset, `${url}: title upper edge below topbar`).toBeGreaterThanOrEqual(0);
    expect(titleOffset, `${url}: title upper edge below topbar`).toBeLessThanOrEqual(100);
    for (const description of await main.locator('.page-header-description').allTextContents()) {
        expect(Array.from(description.trim()).length, `${url}: visible header explanation`).toBeLessThanOrEqual(40);
    }
    const widths = await page.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
    expect(widths.scroll, `${url}: no page overflow`).toBeLessThanOrEqual(widths.viewport);
    return { path: new URL(url).pathname, title, titleOffset, ...widths };
}

async function screenshot(page: Page, filename: string) {
    const directory = process.env['HMS026_SCREENSHOT_DIR'];
    if (!directory || test.info().project.name !== 'chromium') return;
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, filename), fullPage: true, animations: 'disabled' });
}

test('真实设备制卡和换房准备三页在1440/390px的原URL、成功业务状态与页头几何', async ({ page, browser }) => {
    test.skip(process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true', 'Device fixtures use the normal isolated synthetic-role database.');
    test.setTimeout(90_000);
    await reportLogin(page);
    const fixture = await deviceMoveFixture(page, browser);
    const front = fixture.staff;
    const errors: string[] = [];
    front.on('pageerror', error => errors.push(error.message));
    const measurements: Awaited<ReturnType<typeof expectDeviceHeader>>[] = [];
    try {
        await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/u);
        const sourceCommandId = new URL(front.url()).pathname.split('/').at(-1)!;
        const succeeded = await fixture.command(sourceCommandId);
        expect(succeeded).toMatchObject({ state: 'SUCCEEDED', businessState: 'APPLIED', confirmedCardCount: 1, unverifiedCardCount: 0 });
        expect(succeeded.result).toMatchObject({ kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null });
        expect(succeeded.cards).toHaveLength(1);
        const sourcePhysical = succeeded.cards[0]!;
        expect(sourcePhysical.keyCardId).not.toBeNull();
        const sourceStayId = fixture.order.stays[0]!.id;
        const original = await riskLatest(front, fixture.order.id);
        expect(original.stays.find(stay => stay.id === sourceStayId)?.status).toBe('IN_HOUSE');
        const createUrl = new URL('/device-move-preparations/new', 'http://127.0.0.1:5173');
        createUrl.searchParams.set('reservationId', fixture.order.id);
        createUrl.searchParams.set('stayId', sourceStayId);
        await front.setViewportSize({ width: sizes[0].width, height: sizes[0].height });
        await front.goto(createUrl.href);
        await expect(front.getByRole('heading', { name: '准备新房卡', exact: true })).toBeVisible();
        await front.getByLabel('目标房间', { exact: true }).selectOption(fixture.target.id);
        await front.getByLabel('办理原因', { exact: true }).fill('合成设计验收设备换房准备');
        await front.getByLabel('换房制卡桌位', { exact: true }).selectOption(fixture.desk.id);
        await expect(front.getByLabel('目标房制卡数量', { exact: true })).toHaveValue('1');
        await front.getByRole('checkbox', { name: '已核对原住宿、目标房、办理范围、桌位和本次数量，确认仅准备目标房卡', exact: true }).check();
        await expect(front.getByRole('button', { name: '提交目标房制卡准备', exact: true })).toBeEnabled();
        for (const size of sizes) {
            await test.step(`DeviceMoveCreateView ${size.width}px: real in-house stay, target and READY desk`, async () => {
                await front.setViewportSize({ width: size.width, height: size.height });
                await expect(front.getByLabel('目标房间', { exact: true })).toHaveValue(fixture.target.id);
                await expect(front.getByLabel('换房制卡桌位', { exact: true })).toHaveValue(fixture.desk.id);
                await expect(front.getByRole('button', { name: '提交目标房制卡准备', exact: true })).toBeEnabled();
                measurements.push(await expectDeviceHeader(front, createUrl.href, '准备新房卡'));
                await screenshot(front, `front-${size.name}-device-move-create.png`);
            });
        }

        await front.getByRole('button', { name: '提交目标房制卡准备', exact: true }).click();
        await expect(front).toHaveURL(/\/device-move-preparations\/[a-f0-9-]{36}$/u);
        const preparationId = new URL(front.url()).pathname.split('/').at(-1)!;
        const pending = await fixture.preparation(preparationId);
        expect(pending.sourceStayId).toBe(sourceStayId);
        expect(pending.move.targetRoomId).toBe(fixture.target.id);
        const lease = await fixture.claim(pending.commandId);
        expect(lease.payload).toMatchObject({ kind: 'ISSUE', amount: 1, issueKind: 'NEW' });
        const physical = written(lease, `SYNTH-DESIGN-DEVICE-${test.info().project.name}-${crypto.randomUUID()}`);
        await fixture.report(lease.id, { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [physical] });
        const prepared = await fixture.preparation(preparationId);
        expect(prepared).toMatchObject({ readyCardCount: 1, unverifiedCardCount: 0, canCommit: true, consumedAt: null, targetError: null });
        expect(prepared.cards).toHaveLength(1);
        expect(prepared.cards[0]).toMatchObject({ chipSerial: physical.chipSerial, keyCardId: null });
        const preparationUrl = new URL(`/device-move-preparations/${prepared.id}`, createUrl.origin).href;
        for (const size of sizes) {
            await test.step(`DeviceMovePreparationView ${size.width}px: successfully written target card, move uncommitted`, async () => {
                await front.setViewportSize({ width: size.width, height: size.height });
                await front.goto(preparationUrl);
                await expect(front.getByRole('heading', { name: `原房 ${fixture.room.number} → 目标房 ${fixture.target.number}`, exact: true })).toBeVisible();
                await expect(front.getByTestId('move-ready-counts')).toContainText('目标卡 1 张');
                await expect(front.getByTestId('command-card-counts')).toContainText('已确认 1 张');
                await expect(front.locator('.card-row')).toContainText(physical.chipSerial);
                await expect(front.locator('.card-row')).toContainText('保留在这份准备中，尚未关联住宿');
                await expect(front.getByTestId('device-move-final').getByRole('checkbox', { name: '已确认目标卡备好、办理范围和目标房无误，现在完成本次换房', exact: true })).toBeEnabled();
                measurements.push(await expectDeviceHeader(front, preparationUrl, '目标房卡与换房准备'));
                await screenshot(front, `front-${size.name}-device-move-preparation.png`);
            });
        }

        const commandUrl = new URL(`/device-commands/${succeeded.id}`, createUrl.origin).href;
        for (const size of sizes) {
            await test.step(`DeviceCommandView ${size.width}px: persisted successful ISSUE command and physical card`, async () => {
                await front.setViewportSize({ width: size.width, height: size.height });
                await front.goto(commandUrl);
                await expect(front.getByTestId('device-command-result')).toContainText('设备已回报成功');
                await expect(front.getByTestId('command-card-counts')).toContainText('已确认 1 张');
                await expect(front.getByTestId('physical-card-0')).toContainText(sourcePhysical.chipSerial);
                await expect(front.getByTestId('physical-card-0')).toContainText('已登记到住宿');
                await expect(front.getByTestId('device-command-result')).toContainText('已应用到住宿房卡记录');
                measurements.push(await expectDeviceHeader(front, commandUrl, '设备操作结果'));
                await screenshot(front, `front-${size.name}-device-command.png`);
            });
        }
        const after = await riskLatest(front, fixture.order.id);
        expect(after.stays.find(stay => stay.id === sourceStayId)?.status).toBe('IN_HOUSE');
        expect(after.stays.find(stay => stay.id === prepared.targetStayId)).toBeUndefined();
        expect((await fixture.preparation(prepared.id)).consumedAt).toBeNull();
        expect(await fixture.allCards()).toHaveLength(1);
        expect(errors).toEqual([]);
        await test.info().attach('device-page-title-geometry', { body: Buffer.from(JSON.stringify(measurements, null, 2)), contentType: 'application/json' });
    } finally {
        await fixture.close();
    }
});
