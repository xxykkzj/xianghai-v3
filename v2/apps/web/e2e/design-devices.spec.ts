import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { commandFixture, createIssueFromUI, written } from './command-fixtures.js';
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

test('真实设备制卡页在1440/390px的原URL、成功业务状态与页头几何', async ({ page, browser }) => {
    test.skip(process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true', 'Device fixtures use the normal isolated synthetic-role database.');
    test.setTimeout(90_000);
    await reportLogin(page);
    const fixture = await commandFixture(page, browser);
    const front = fixture.staff;
    const errors: string[] = [];
    front.on('pageerror', error => errors.push(error.message));
    const measurements: Awaited<ReturnType<typeof expectDeviceHeader>>[] = [];
    try {
        const issueId = await createIssueFromUI(fixture, '1');
        const lease = await fixture.claim(issueId);
        await fixture.report(issueId, { kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null, cards: [written(lease, 'SYNTH-DESIGN-' + crypto.randomUUID())] });
        await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/u);
        const succeeded = await fixture.command(issueId);
        expect(succeeded).toMatchObject({ state: 'SUCCEEDED', businessState: 'APPLIED', confirmedCardCount: 1, unverifiedCardCount: 0 });
        expect(succeeded.result).toMatchObject({ kind: 'ISSUE', outcome: 'SUCCESS', errorCode: null });
        expect(succeeded.cards).toHaveLength(1);
        const sourcePhysical = succeeded.cards[0]!;
        expect(sourcePhysical.keyCardId).not.toBeNull();
        const commandUrl = new URL(`/device-commands/${succeeded.id}`, front.url()).href;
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
        expect(errors).toEqual([]);
        await test.info().attach('device-page-title-geometry', { body: Buffer.from(JSON.stringify(measurements, null, 2)), contentType: 'application/json' });
    } finally {
        await fixture.close();
    }
});
