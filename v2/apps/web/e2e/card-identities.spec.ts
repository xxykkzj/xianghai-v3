import { expectSignedIn } from './helpers/session.js';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { KeyCardsResponseSchema, SessionResponseSchema } from '@hms/contracts';
import { syntheticCardIdentityFixture, syntheticPrintedCardNumber } from './card-fixtures';

async function expandCard(page: Page, row: Locator) {
  const button = row.getByRole('button', { name: '展开', exact: true });
  const id = await button.getAttribute('aria-controls');
  expect(id).toBeTruthy(); await button.click();
  const detail = page.locator(`[id="${id}"]`); await expect(detail).toBeVisible();
  return detail;
}

test('KEY-02 KEY-03：前台逐卡区分旧号与芯片，首次补填丢响应后恢复且不能改写', async ({ page }) => {
  const fixture = syntheticCardIdentityFixture(test.info().project.name);
  const printedNumber = syntheticPrintedCardNumber(test.info(), 301);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/login');
  await page.getByLabel('合成身份').selectOption({ label: '合成前台' });
  await page.getByRole('button', { name: '使用合成身份进入' }).click();
  await expectSignedIn(page);
  const initial = KeyCardsResponseSchema.parse(await (await page.request.get('/api/key-cards')).json()).cards;
  const deviceBefore = initial.find(card => card.id === fixture.deviceId)!;
  const legacyBefore = initial.find(card => card.id === fixture.legacyId)!;
  expect(deviceBefore).toMatchObject({ printedCardNumber: null, chipSerial: fixture.chipSerial, source: 'DEVICE', version: 1 });
  expect(legacyBefore).toMatchObject({ printedCardNumber: null, chipSerial: null, serial: fixture.legacySerial });
  await page.goto(`/key-cards?stay=${deviceBefore.stayId}`);
  const device = page.getByTestId(`key-card-${fixture.deviceId}`);
  const legacy = page.getByTestId(`key-card-${fixture.legacyId}`);
  const deviceDetail = await expandCard(page, device), legacyDetail = await expandCard(page, legacy);
  await expect(deviceDetail.getByTestId('printed-card-number')).toHaveText('卡面号：未登记');
  await expect(deviceDetail.getByTestId('chip-serial')).toHaveText(`芯片序列号：${fixture.chipSerial}`);
  await expect(legacyDetail.getByTestId('printed-card-number')).toHaveText('卡面号：未登记');
  await expect(legacyDetail.getByTestId('legacy-card-number')).toContainText(`旧记录号：${fixture.legacySerial}（类型未确认`);
  await expect(legacy.getByRole('button', { name: '补填卡面号', exact: true })).toHaveCount(0);
  await expect(deviceDetail).toContainText('合成管理员');
  await expect(legacyDetail).toContainText('历史未记录');
  await device.getByRole('button', { name: '补填卡面号', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认补填卡面号', exact: true })).toBeDisabled();
  await page.getByLabel('卡面印刷号码', { exact: true }).fill(printedNumber);
  await page.getByLabel('补填原因', { exact: true }).fill('合成实物卡面核对');
  expect(await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 360, scroll: 360 });
  let lost = false;
  const url = `**/api/key-cards/${fixture.deviceId}/printed-number`;
  const loseResponse = async (route: Route) => {
    if (route.request().method() !== 'POST' || lost) { await route.continue(); return; }
    lost = true;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort('connectionfailed');
  };
  await page.route(url, loseResponse);
  try {
    await page.getByRole('button', { name: '确认补填卡面号', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    expect(lost).toBe(true);
    const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    expect(storage).not.toContain(printedNumber);
    expect(storage).not.toContain(fixture.chipSerial);
    expect(storage).not.toContain('合成实物卡面核对');
    await page.reload();
    await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('房卡记录已确认');
  } finally { await page.unroute(url, loseResponse); }
  const recoveredDetail = await expandCard(page, device);
  await expect(recoveredDetail.getByTestId('printed-card-number')).toHaveText(`卡面号：NO.${printedNumber}`);
  await expect(recoveredDetail.getByTestId('chip-serial')).toHaveText(`芯片序列号：${fixture.chipSerial}`);
  await expect(device.getByRole('button', { name: '补填卡面号', exact: true })).toHaveCount(0);
  const after = KeyCardsResponseSchema.parse(await (await page.request.get(`/api/key-cards?stayId=${deviceBefore.stayId}`)).json()).cards;
  expect(after.find(card => card.id === fixture.deviceId)).toEqual({ ...deviceBefore, version: 2, printedCardNumber: `NO.${printedNumber}` });
  expect(after.find(card => card.id === fixture.legacyId)).toEqual(legacyBefore);
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  const refused = await page.request.post(`/api/key-cards/${fixture.deviceId}/printed-number`, { data: { expectedVersion: 2, printedCardNumber: syntheticPrintedCardNumber(test.info(), 302), reason: '合成禁止改写' }, headers: { origin: 'http://127.0.0.1:5173', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() } });
  expect(refused.status()).toBe(409);
  expect(await refused.json()).toMatchObject({ code: 'CARD_PRINTED_NUMBER_IMMUTABLE' });
  expect(await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 360, scroll: 360 });
  expect(pageErrors).toEqual([]);
});
