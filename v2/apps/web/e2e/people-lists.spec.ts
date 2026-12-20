import { expect, test, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { BlacklistEntryResponseSchema, BlacklistMutationResponseSchema, PersonalExportResponseSchema, PersonWriteResponseSchema } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports';
const ExcelJS = createRequire(new URL('../../api/package.json', import.meta.url))('exceljs') as { Workbook: new () => { xlsx: { load(bytes: Uint8Array): Promise<unknown> }; worksheets: { getSheetValues(): unknown }[] } };
const unique = () => crypto.randomUUID().slice(0, 8);
async function assertPrivateSearch(page: Page, values: string[]) {
  const stored = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  for (const value of values) { expect(stored).not.toContain(value); expect(page.url()).not.toContain(value); }
}

test('PPL-01 PPL-04：真实50项游标加载更多不重不漏，列表电话脱敏且翻页清选', async ({ page }) => {
  await reportLogin(page);
  const prefix = `合成累计客${unique()}`, phone = '13800000000', expected: string[] = [];
  for (let offset = 0; offset < 55; offset += 5) {
    await Promise.all(Array.from({ length: Math.min(5, 55 - offset) }, async (_, index) => {
      const value = PersonWriteResponseSchema.parse(await reportWrite(page, '/people', { name: `${prefix}${offset + index}`, gender: 'MALE', phone, preferences: [], remarks: '', document: null }));
      expected.push(value.personId);
    }));
  }
  await page.goto('/people');
  await page.getByLabel('搜索姓名或联系电话').fill(prefix);
  await page.getByRole('button', { name: '查询客档', exact: true }).click();
  const table = page.getByTestId('people-table'), rows = table.locator('tr[data-person-id]');
  await expect(rows).toHaveCount(50);
  await expect(table).toContainText('138****0000');
  await expect(table).not.toContainText(phone);
  const firstName = await rows.first().locator('a.cell-text').innerText();
  const firstSelection = rows.first().getByRole('checkbox', { name: `选择导出${firstName}`, exact: true });
  await firstSelection.focus();
  await expect(firstSelection).toBeFocused();
  await firstSelection.press('Space');
  await expect(firstSelection).toBeChecked();
  await expect(page.locator('.export-toolbar').getByText('已选 1 人', { exact: true })).toBeVisible();
  const request = page.waitForRequest(value => new URL(value.url()).pathname === '/api/people/search' && Boolean(value.postDataJSON().after));
  await page.getByRole('button', { name: '加载更多客档', exact: true }).click();
  const body: unknown = (await request).postDataJSON();
  expect(body).toMatchObject({ query: prefix, archived: false });
  expect(body).toHaveProperty('after', expect.stringMatching(/^[a-f0-9-]{36}$/));
  await expect(rows).toHaveCount(55);
  const ids = await rows.evaluateAll(values => values.map(value => value.getAttribute('data-person-id')));
  expect(new Set(ids).size).toBe(55);
  expect([...ids].sort()).toEqual([...expected].sort());
  await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '加载更多客档', exact: true })).toHaveCount(0);
  await assertPrivateSearch(page, [prefix, phone]);
});

test('PPL-02 IDC-03：真实100项黑名单游标累计，姓名原因状态三字段与完整原因展开可达', async ({ page }) => {
  await reportLogin(page);
  const prefix = `合成累计名单${unique()}`, reason = '合成需现场核对的完整原因', expected: string[] = [];
  for (let offset = 0; offset < 105; offset += 5) {
    await Promise.all(Array.from({ length: Math.min(5, 105 - offset) }, async (_, index) => {
      const value = BlacklistMutationResponseSchema.parse(await reportWrite(page, '/blacklist-entries', { name: `${prefix}${offset + index}`, dharmaName: '合成法名', phone: null, reason, document: { action: 'CLEAR' } }));
      expected.push(value.entry.id);
    }));
  }
  await page.goto('/blacklists');
  await page.getByLabel('搜索姓名或法名').fill(prefix);
  await page.getByRole('button', { name: '查询黑名单', exact: true }).click();
  const table = page.getByTestId('blacklists-table'), rows = table.locator('tr[data-blacklist-id]');
  await expect(rows).toHaveCount(100);
  const request = page.waitForRequest(value => new URL(value.url()).pathname === '/api/blacklist-entries/search' && Boolean(value.postDataJSON().after));
  await page.getByRole('button', { name: '加载更多黑名单', exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({ search: prefix, active: 'true', after: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  await expect(rows).toHaveCount(105);
  const ids = await rows.evaluateAll(values => values.map(value => value.getAttribute('data-blacklist-id')));
  expect(new Set(ids).size).toBe(105);
  expect([...ids].sort()).toEqual([...expected].sort());
  await page.setViewportSize({ width: 390, height: 844 });
  const row = rows.first();
  await expect(row).toContainText(reason);
  await expect(row).toContainText('启用');
  await row.getByRole('button', { name: '展开', exact: true }).click();
  const target = await row.getByRole('button', { name: '收起', exact: true }).getAttribute('aria-controls');
  expect(target).toBeTruthy();
  const details = page.locator(`[id="${target}"]`);
  await expect(details).toContainText(`列入原因：${reason}`);
  await expect(details).toContainText('合成法名');
  await row.getByRole('button', { name: '收起', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(row.getByRole('button', { name: '展开', exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await assertPrivateSearch(page, [prefix]);
});

test('PPL-02 INV-G：切换黑名单读取失败不能误保存旧记录，明确新增中止迟到详情', async ({ page }) => {
  await reportLogin(page);
  const prefix = `合成详情上下文${unique()}`;
  const records = [];
  for (const suffix of ['甲', '乙']) {
    const saved = BlacklistMutationResponseSchema.parse(await reportWrite(page, '/blacklist-entries', { name: `${prefix}${suffix}`, dharmaName: null, phone: null, reason: `合成${suffix}原原因`, document: { action: 'CLEAR' } })).entry;
    const response = await page.request.get(`/api/blacklist-entries/${saved.id}`);
    expect(response.ok()).toBe(true);
    records.push(BlacklistEntryResponseSchema.parse(await response.json()).entry);
  }
  const [first, second] = records;
  if (!first || !second) throw new Error('synthetic blacklist fixture missing');
  await page.goto('/blacklists');
  await page.getByLabel('搜索姓名或法名').fill(prefix);
  await page.getByRole('button', { name: '查询黑名单', exact: true }).click();
  const form = page.locator('.blacklist-maintenance'), writes: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if ((request.method() === 'POST' && path === '/api/blacklist-entries') || (request.method() === 'PUT' && /^\/api\/blacklist-entries\/[a-f0-9-]{36}$/.test(path))) writes.push(path);
  });
  await page.getByTestId(`blacklist-${first.id}`).getByRole('button', { name: `维护${first.name}`, exact: true }).click();
  await expect(form.getByLabel('姓名', { exact: true })).toHaveValue(first.name);
  await expect(form.getByRole('button', { name: '保存黑名单记录', exact: true })).toBeEnabled();
  await page.route(`**/api/blacklist-entries/${second.id}`, route => route.abort('connectionfailed'), { times: 1 });
  await page.getByTestId(`blacklist-${second.id}`).getByRole('button', { name: `维护${second.name}`, exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('CONNECTION_INTERRUPTED');
  await expect(form.getByLabel('姓名', { exact: true })).toHaveValue('');
  await expect(form.getByLabel('列入原因', { exact: true })).toHaveValue('');
  await expect(form.getByRole('button', { name: '保存黑名单记录', exact: true })).toBeDisabled();
  await expect(form.getByRole('heading', { name: '维护黑名单记录', exact: true })).toBeVisible();
  await form.locator('form').evaluate(element => element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(writes).toEqual([]);

  let release = () => {}, entered = () => {}, finished = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  const settled = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/blacklist-entries/${second.id}`, async route => {
    const response = await route.fetch(); entered(); await gate;
    try { await route.fulfill({ response }); }
    catch { /* Explicit new-record mode aborts the original browser read. */ }
    finally { finished(); }
  });
  try {
    await page.getByTestId(`blacklist-${second.id}`).getByRole('button', { name: `维护${second.name}`, exact: true }).click();
    await arrived;
    await form.getByRole('button', { name: '改为新增记录', exact: true }).click();
    await expect(form.getByRole('heading', { name: '新增黑名单记录', exact: true })).toBeVisible();
    await expect(form.getByLabel('姓名', { exact: true })).toBeEnabled();
    release(); await settled;
    await expect(form.getByLabel('姓名', { exact: true })).toHaveValue('');
    await expect(form.getByRole('heading', { name: '新增黑名单记录', exact: true })).toBeVisible();
    expect(writes).toEqual([]);
    for (const before of records) {
      const response = await page.request.get(`/api/blacklist-entries/${before.id}`);
      expect(response.ok()).toBe(true);
      expect(BlacklistEntryResponseSchema.parse(await response.json()).entry).toEqual(before);
    }
    await assertPrivateSearch(page, records.flatMap(record => [record.name, record.reason]));
  } finally { release(); }
});

test('PPL-04 INV-G：列表导出丢响应保持原UUID，空选折叠和切宽后核对原文件快照', async ({ page }) => {
  await reportLogin(page);
  const prefix = `合成列表导出${unique()}`, number = `SYNTH${unique().toUpperCase()}12345`, names = [`${prefix}甲`, `${prefix}乙`];
  for (const name of names) await reportWrite(page, '/people', { name, gender: 'MALE', phone: null, preferences: [], remarks: '', document: { type: 'PASSPORT', number: name === names[0] ? number : `${number}B` } });
  await page.goto('/people');
  await page.getByLabel('搜索姓名或联系电话').fill(prefix);
  await page.getByRole('button', { name: '查询客档', exact: true }).click();
  for (const name of names) {
    const selection = page.getByRole('checkbox', { name: `选择导出${name}`, exact: true });
    await selection.focus();
    await expect(selection).toBeFocused();
    await selection.press('Space');
    await expect(selection).toBeChecked();
  }
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByLabel('导出用途').fill('合成选择快照验收');
  const path = '**/api/people/exports';
  let originalKey: string | null = null, generatedKey: string | null = null;
  await page.route(path, async route => {
    originalKey = route.request().headers()['idempotency-key'] ?? null;
    const response = await route.fetch();
    const metadata = PersonalExportResponseSchema.parse(await response.json());
    expect(metadata.count).toBe(2);
    generatedKey = metadata.key;
    await route.abort('connectionfailed');
  });
  await page.getByRole('button', { name: '生成客档导出', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  expect(originalKey).toMatch(/^[a-f0-9-]{36}$/);
  await page.unroute(path);
  await page.getByRole('button', { name: '收起导出', exact: true }).click();
  await page.getByRole('button', { name: '查询客档', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '用原请求核对', exact: true })).toBeVisible();
  await assertPrivateSearch(page, [...names, number, prefix]);
  await page.reload();
  await expect(page.getByLabel('搜索姓名或联系电话')).toHaveValue('');
  const reconciliation = page.waitForRequest(value => new URL(value.url()).pathname === `/api/people/operations/${originalKey}`);
  await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
  expect((await reconciliation).method()).toBe('GET');
  await expect(page.getByRole('button', { name: '下载客档文件', exact: true })).toBeVisible();
  await expect(page.getByText('本次文件含 2 份客档', { exact: false })).toBeVisible();
  await page.getByLabel('搜索姓名或联系电话').fill(`合成空查询${unique()}`);
  await page.getByRole('button', { name: '查询客档', exact: true }).click();
  await expect(page.getByTestId('people-table').locator('tr[data-person-id]')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载客档文件', exact: true }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe(`hms-people-${generatedKey}.xlsx`);
  const filePath = await file.path(); expect(filePath).not.toBeNull();
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await readFile(filePath!));
  const values = JSON.stringify(workbook.worksheets[0]?.getSheetValues());
  for (const name of names) expect(values).toContain(name);
  expect(values).not.toContain(number);
  await assertPrivateSearch(page, [...names, number, prefix]);
});
