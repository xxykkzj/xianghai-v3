import { expect, test, type Page } from '@playwright/test';
import { reportLogin } from './helpers/reports.js';

const explanation = '人次按客档与订单去重，人晚按客档与北京时间日期去重，房晚按物理房间与日期去重。同日换房不会重复计算同一人的一晚，零晚住宿有人次、没有人晚。';

interface Color { red: number; green: number; blue: number; alpha: number }
function parseColor(value: string): Color {
    const match = /^rgba?\(([^)]+)\)$/.exec(value);
    const [red, green, blue, alpha = 1] = (match?.[1] ?? '').split(',').map(Number);
    if (red === undefined || green === undefined || blue === undefined || ![red, green, blue, alpha].every(Number.isFinite)) {
        throw new Error(`Unexpected computed color: ${value}`);
    }
    return { red, green, blue, alpha };
}
function composite(color: Color, canvas: Color): Color {
    return {
        red: color.red * color.alpha + canvas.red * (1 - color.alpha),
        green: color.green * color.alpha + canvas.green * (1 - color.alpha),
        blue: color.blue * color.alpha + canvas.blue * (1 - color.alpha), alpha: 1,
    };
}
function luminance(color: Color) {
    const channel = (value: number) => {
        const normalized = value / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
}
function contrast(text: string, background: string, surface: string) {
    const actualBackground = composite(parseColor(background), parseColor(surface));
    const textLuminance = luminance(composite(parseColor(text), actualBackground));
    const backgroundLuminance = luminance(actualBackground);
    return (Math.max(textLuminance, backgroundLuminance) + 0.05) / (Math.min(textLuminance, backgroundLuminance) + 0.05);
}

async function mountWidgets(page: Page) {
    // Vite serves a test-only HTML entry; its static module imports mount real components.
    await page.goto('/e2e/fixtures/design-widgets.html');
    await expect(page.getByTestId('design-widgets')).toBeVisible();
}

test.beforeEach(async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Synthetic browser baseURL is required');
    const origin = new URL(baseURL);
    if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname)) {
        throw new Error('Design widget tests require a local synthetic server');
    }
    await page.route('**/*', async route => {
        if (new URL(route.request().url()).origin !== origin.origin) await route.abort('blockedbyclient');
        else await route.continue();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await reportLogin(page);
    await mountWidgets(page);
});

test.afterEach(async ({ page }) => {
    // The fixture's pagehide listener synchronously unmounts before leaving its document.
    await page.goto('about:blank');
});

test('数字条区分未登记和零，键盘打开480px明细并返回焦点', async ({ page }) => {
    const unknown = page.getByRole('button', { name: '人数待登记：未登记，查看明细', exact: true });
    await expect(unknown).toBeVisible();
    await expect(unknown.locator('.kpi-value')).toHaveText('—');
    await expect(unknown.locator('.kpi-value')).toHaveAttribute('aria-label', '未登记');
    const zero = page.locator('.kpi-item').filter({ has: page.getByText('今日到达', { exact: true }) }).locator('.kpi-value');
    const trigger = page.getByRole('button', { name: '今日在住：12，查看明细', exact: true });
    await expect(zero).toHaveText('0');
    await expect(trigger.locator('.kpi-value')).toHaveText('12');
    await expect(zero).toHaveCSS('font-weight', '400');
    await expect(trigger.locator('.kpi-value')).toHaveCSS('font-weight', '600');
    expect(await zero.evaluate(element => getComputedStyle(element).color)).not.toBe(
        await trigger.locator('.kpi-value').evaluate(element => getComputedStyle(element).color),
    );

    await trigger.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: '合成数字条明细', exact: true });
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveCSS('width', '480px');
    await expect(drawer).toHaveCSS('transform', 'none');
    await expect(page.getByTestId('design-drawer-content')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    const overlay = page.locator('.el-overlay').filter({ has: drawer });
    await expect(overlay).toHaveCSS('position', 'fixed');
    await overlay.click({ position: { x: 24, y: 24 } });
    await expect(drawer).toBeHidden();
});

test('390px明细全屏，Escape关闭并返回数字条', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const trigger = page.getByRole('button', { name: '今日在住：12，查看明细', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: '合成数字条明细', exact: true });
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveCSS('width', '390px');
    await expect(drawer).toHaveCSS('transform', 'none');
    const box = await drawer.boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBe(390);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
});

test('待核对保留各基础状态，长说明可用键盘打开和关闭', async ({ page }) => {
    const surface = await page.getByTestId('design-widget-host').evaluate(element => getComputedStyle(element).backgroundColor);
    for (const [state, label] of [
        ['available', '可入住'], ['held', '已预留'], ['in-house', '已入住'],
        ['cleaning', '待清扫'], ['closed', '已停用'], ['non-guest', '非客房'],
    ] as const) {
        const baseline = page.getByTestId(`widget-state-${state}-base`).locator('.status-badge');
        const combined = page.getByTestId(`widget-state-${state}-verified`);
        const base = combined.locator(`.status-badge[data-state="${state}"]`);
        const verify = combined.locator('.status-badge[data-state="verify"]');
        await expect(combined.locator('.room-state-group')).toHaveClass(/room-state-needs-verification/);
        await expect(combined.locator('.room-state-group')).toHaveCSS('outline-width', '1px');
        await expect(combined.locator('.room-state-group')).toHaveCSS('outline-style', 'solid');
        expect(await combined.locator('.room-state-group').evaluate(element => getComputedStyle(element).outlineColor)).toBe(
            await verify.evaluate(element => getComputedStyle(element).color),
        );
        await expect(base).toHaveText(label);
        await expect(verify).toHaveText('待核对');
        expect(await base.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(
            await baseline.evaluate(element => getComputedStyle(element).backgroundColor),
        );
        expect(await base.evaluate(element => getComputedStyle(element).color)).toBe(
            await baseline.evaluate(element => getComputedStyle(element).color),
        );
        expect(await base.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(
            await verify.evaluate(element => getComputedStyle(element).backgroundColor),
        );
        expect(await verify.evaluate(element => getComputedStyle(element).borderTopColor)).toBe(
            await verify.evaluate(element => getComputedStyle(element).color),
        );
        for (const [name, badge] of [['base', base], ['verify', verify]] as const) {
            const colors = await badge.evaluate(element => {
                const style = getComputedStyle(element);
                return { text: style.color, background: style.backgroundColor };
            });
            expect(contrast(colors.text, colors.background, surface), `${state} ${name} text contrast`).toBeGreaterThanOrEqual(4.5);
        }
    }
    const help = page.getByRole('button', { name: '完整统计口径', exact: true });
    await expect.poll(() => help.getAttribute('aria-describedby')).toBeNull();
    await help.focus();
    await page.keyboard.press('Enter');
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(help).toHaveAttribute('aria-describedby', /^\S+$/);
    expect(await help.evaluate(button => {
        const descriptionId = button.getAttribute('aria-describedby');
        return {
            tagName: button.tagName,
            description: descriptionId ? document.getElementById(descriptionId)?.textContent : null,
        };
    })).toEqual({ tagName: 'BUTTON', description: explanation });
    const popover = page.getByRole('tooltip').filter({ hasText: explanation });
    await expect(popover).toBeVisible();
    await expect(popover).toContainText(explanation);
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(help).toBeFocused();
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => help.getAttribute('aria-describedby')).toBeNull();
});

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`${size.width}px抽屉内说明按层关闭并返回原数字条`, async ({ page }) => {
        await page.setViewportSize(size);
        const trigger = page.getByRole('button', { name: '今日在住：12，查看明细', exact: true });
        const drawer = page.getByRole('dialog', { name: '合成数字条明细', exact: true });
        const help = drawer.getByRole('button', { name: '抽屉内统计口径', exact: true });

        await test.step('已关闭的说明按钮不拦截抽屉 Escape', async () => {
            await trigger.focus();
            await page.keyboard.press('Enter');
            await expect(drawer).toBeVisible();
            await expect(drawer).toHaveCSS('transform', 'none');
            await expect(help).toHaveAttribute('aria-expanded', 'false');
            await expect.poll(() => help.getAttribute('aria-describedby')).toBeNull();
            await help.focus();
            await expect(help).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(drawer).toBeHidden();
            await expect(trigger).toBeFocused();
        });

        await test.step('先关闭说明并回说明按钮，再关闭抽屉并回数字条', async () => {
            await page.keyboard.press('Enter');
            await expect(drawer).toBeVisible();
            await expect(drawer).toHaveCSS('transform', 'none');
            await help.focus();
            await page.keyboard.press('Enter');
            await expect(help).toHaveAttribute('aria-expanded', 'true');
            await expect(help).toHaveAttribute('aria-describedby', /^\S+$/);
            expect(await help.evaluate(button => {
                const descriptionId = button.getAttribute('aria-describedby');
                return descriptionId ? document.getElementById(descriptionId)?.textContent : null;
            })).toBe(explanation);
            const popover = page.getByRole('tooltip').filter({ hasText: '抽屉内统计口径' });
            await expect(popover).toBeVisible();
            await expect(popover).toContainText(explanation);
            await page.keyboard.press('Escape');
            await expect(popover).toBeHidden();
            await expect(help).toHaveAttribute('aria-expanded', 'false');
            await expect.poll(() => help.getAttribute('aria-describedby')).toBeNull();
            await expect(help).toBeFocused();
            await expect(drawer).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(drawer).toBeHidden();
            await expect(trigger).toBeFocused();
        });
    });
}
