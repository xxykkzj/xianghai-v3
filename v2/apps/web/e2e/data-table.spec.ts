import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  if (!baseURL) throw new Error('A local synthetic origin is required');
  const origin = new URL(baseURL);
  if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Component acceptance requires a local synthetic server');
  await page.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== origin.origin) await route.abort('blockedbyclient');
    else await route.continue();
  });
});
test.afterEach(async ({ page }) => { await page.goto('about:blank'); });

for (const width of [1440, 390]) {
  test(`DataTable ${width}：单份真实行、三业务字段、独立动作、完整编号、展开键盘和持久状态`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/e2e/fixtures/data-table.html');
    const table = page.locator('.data-table');
    const rows = page.getByTestId('synthetic-table-row');
    await expect(rows).toHaveCount(15);
    await expect(table.locator('.el-table__body')).toHaveCount(1);
    expect(await rows.first().evaluate(element => element.tagName)).toBe('TR');
    const id = await rows.first().getAttribute('data-record-id');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const keys = await rows.evaluateAll(elements => elements.map(element => element.getAttribute('data-record-id')));
    expect(new Set(keys).size).toBe(15);
    const first = rows.first();
    if (width === 390) {
      await expect(first.locator('td.data-table-primary:visible')).toHaveCount(3);
      await expect(first.locator('.data-table-mobile-label:visible')).toHaveText(['房号', '类型', '状态']);
      await expect(first.locator('td.data-table-secondary')).toBeHidden();
      await expect(table.locator('.el-table__header-wrapper')).toBeHidden();
    } else {
      await expect(table.locator('.el-table__header-wrapper')).toBeVisible();
      const lastRow = await rows.nth(14).boundingBox();
      expect(lastRow).not.toBeNull(); expect(lastRow!.y + lastRow!.height).toBeLessThanOrEqual(900);
    }
    const observations = page.getByTestId('table-observations');
    await first.getByRole('button', { name: '核对合成房1', exact: true }).click();
    await expect(observations).toContainText(`行点击 0 · 独立动作 1 · 已选择 0 · 原编号 ${id}`);
    const checkbox = first.getByRole('checkbox', { name: '选择合成房1', exact: true });
    const checkboxBox = await checkbox.boundingBox(), selectionBox = await first.locator('td.data-table-selection').boundingBox(), roomBox = await first.locator('td.data-table-primary').first().boundingBox();
    expect(checkboxBox).not.toBeNull(); expect(selectionBox).not.toBeNull(); expect(roomBox).not.toBeNull();
    expect(checkboxBox!.x).toBeGreaterThanOrEqual(selectionBox!.x);
    expect(checkboxBox!.x + checkboxBox!.width).toBeLessThanOrEqual(selectionBox!.x + selectionBox!.width);
    const overlapsRoom = checkboxBox!.x < roomBox!.x + roomBox!.width && roomBox!.x < checkboxBox!.x + checkboxBox!.width && checkboxBox!.y < roomBox!.y + roomBox!.height && roomBox!.y < checkboxBox!.y + checkboxBox!.height;
    expect(overlapsRoom, 'The real checkbox must not overlap the adjacent business cell').toBe(false);
    await checkbox.check();
    await expect(observations).toContainText('行点击 0 · 独立动作 1 · 已选择 1');
    await first.getByText('合成房1', { exact: true }).click();
    await expect(observations).toContainText(`行点击 1 · 独立动作 1 · 已选择 1 · 原编号 ${id}`);
    const toggle = first.getByRole('button', { name: '展开', exact: true });
    await toggle.focus(); await toggle.press('Enter');
    const draft = page.getByRole('textbox', { name: '合成房1仅组件夹具草稿', exact: true });
    await expect(draft).toBeVisible(); await draft.fill('合成未提交状态');
    await draft.press('Escape');
    await expect(draft).toBeHidden(); await expect(first.getByRole('button', { name: '展开', exact: true })).toBeFocused();
    await expect(page.getByLabel('合成房1仅组件夹具草稿', { exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '替换同编号快照', exact: true }).click();
    expect(await rows.evaluateAll(elements => elements.map(element => element.getAttribute('data-record-id')))).toEqual(keys);
    await expect(first.getByRole('checkbox', { name: '选择合成房1', exact: true })).toBeChecked();
    await first.getByRole('button', { name: '展开', exact: true }).click();
    await expect(draft).toHaveValue('合成未提交状态');
    await expect(first).toContainText('已刷新');
    await page.setViewportSize({ width: width === 390 ? 1440 : 390, height: 900 });
    await expect(draft).toHaveValue('合成未提交状态');
    await expect(page.getByRole('button', { name: '核对合成房1', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: '加载更多', exact: true }).click(); await expect(rows).toHaveCount(16);
    await expect(page.getByRole('button', { name: '加载更多', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(observations).toContainText('行点击 1 · 独立动作 1 · 已选择 1');
  });
}
