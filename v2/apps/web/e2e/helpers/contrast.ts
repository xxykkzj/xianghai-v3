import { expect, type Locator } from '@playwright/test';

interface Color { red: number; green: number; blue: number; alpha: number }
function parseColor(value: string): Color {
    const match = /^rgba?\(([^)]+)\)$/.exec(value);
    const [red, green, blue, alpha = 1] = (match?.[1] ?? '').split(',').map(Number);
    if (red === undefined || green === undefined || blue === undefined || ![red, green, blue, alpha].every(Number.isFinite))
        throw new Error(`Unexpected computed color: ${value}`);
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

/** Check the rendered table palette, including transparent cells on ancestor backgrounds. */
export async function expectTableHeaderContrast(table: Locator): Promise<void> {
    const headers = table.locator('.el-table__header-wrapper th .cell').filter({ hasText: /\S/ });
    await expect(headers.first()).toBeVisible();
    const samples = await headers.evaluateAll(elements => elements.filter(element => element.textContent?.trim()).map(element => {
        const backgrounds: string[] = [];
        for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement)
            backgrounds.unshift(getComputedStyle(ancestor).backgroundColor);
        return { label: element.textContent!.trim(), text: getComputedStyle(element).color, backgrounds };
    }));
    expect(samples.length, 'A visible table must have text headers to check').toBeGreaterThan(0);
    for (const sample of samples) {
        // Chromium's unpainted canvas is white; painted ancestors replace or blend over it.
        const background = sample.backgrounds.reduce((canvas, value) => composite(parseColor(value), canvas), {
            red: 255, green: 255, blue: 255, alpha: 1,
        });
        const foregroundLuminance = luminance(composite(parseColor(sample.text), background));
        const backgroundLuminance = luminance(background);
        const ratio = (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
            / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
        expect(ratio, `${sample.label} header text contrast (${sample.text})`).toBeGreaterThanOrEqual(4.5);
    }
}
