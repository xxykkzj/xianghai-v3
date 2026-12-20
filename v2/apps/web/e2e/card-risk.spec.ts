import { expectSignedIn } from './helpers/session.js';
import { expect, test, type Page } from '@playwright/test';
import { ReservationResponseSchema } from '@hms/contracts';
import { acknowledgeSetupRisk, riskCards, riskDraft, riskLatest, riskOrder, riskPlacement, riskSetup, riskWriteOk } from './card-risk-fixtures';
import { syntheticPrintedCardNumber } from './card-fixtures';

async function login(page: Page) {
  await page.goto('/login'); await page.getByLabel('合成身份').selectOption({ label: '合成管理员' });
  await page.getByRole('button', { name: '使用合成身份进入' }).click(); await expectSignedIn(page);
}
async function review(page: Page, action: string, printedNumber: string) {
  const panel = page.getByTestId('card-risk-confirmation');
  await expect(panel).toBeVisible(); await expect(panel).toContainText('卡面印刷号码：NO.' + printedNumber);
  await expect(panel).toContainText('芯片序列号：未登记'); await expect(panel).toContainText('已列为待收回');
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await expect(panel.getByRole('button', { name: '确认风险并继续' + action, exact: true })).toBeDisabled();
  return panel;
}
async function confirm(page: Page, action: string) {
  const panel = page.getByTestId('card-risk-confirmation');
  await panel.getByRole('checkbox').check(); await panel.getByRole('button', { name: '确认风险并继续' + action, exact: true }).click();
}
async function choosePersonRoom(page: Page, roomId: string, preview = true) {
  await page.getByRole('button', { name: '添加分房行', exact: true }).click();
  await page.getByLabel('第 1 间房间', { exact: true }).selectOption(roomId);
  const select = page.getByLabel('合成风险访客安排到'), value = await select.locator('option').nth(1).getAttribute('value');
  expect(value).toBeTruthy(); await select.selectOption(value!);
  if (preview) { await page.getByRole('button', { name: '核查分房方案', exact: true }).click(); await expect(page.getByTestId('allocation-preview')).toContainText('可以确认'); }
}
test('KEY-09 Q11 ALLOC-08：360px 分房旧卡变化须重新勾选，确认丢响应沿原编号恢复', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 }); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); await login(page);
  const printed = syntheticPrintedCardNumber(test.info(), 9001), f = await riskSetup(page, printed), order = await riskOrder(page);
  const path = '/api/reservations/' + order.id + '/allocation/commit', keys: string[] = [], bodies: unknown[] = [];
  page.on('request', request => { if (request.url().endsWith(path) && request.method() === 'POST') { keys.push(request.headers()['idempotency-key']!); bodies.push(request.postDataJSON()); } });
  await page.goto('/reservations/' + order.id); await page.getByRole('button', { name: '安排房间', exact: true }).click(); await choosePersonRoom(page, f.rooms[0]!.id);
  await page.getByRole('button', { name: '确认分房', exact: true }).click(); const panel = await review(page, '分房', printed);
  expect((await riskLatest(page, order.id)).stays).toHaveLength(0);
  await expect(page.getByLabel('第 1 间房间', { exact: true })).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await riskWriteOk(page, '/key-cards/' + f.card.id + '/record-lost', { expectedVersion: f.card.version, reason: '合成风险清单变化', occurrence: { kind: 'NOW' } });
  await panel.getByRole('button', { name: '确认风险并继续分房', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('已经变化'); await expect(panel).toContainText('遗失卡'); await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await expect(panel.getByRole('button', { name: '确认风险并继续分房', exact: true })).toBeDisabled();
  expect((await riskLatest(page, order.id)).stays).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth)).toBe(true);
  await page.screenshot({ path: '.runtime/m8-card-risk-web/risk-mobile-' + test.info().project.name + '.png', fullPage: true });
  await page.route('**' + path, async route => { const result = await route.fetch(); expect(result.status()).toBe(200); await route.abort('connectionfailed'); }, { times: 1 });
  await confirm(page, '分房'); await expect(page.getByRole('alert')).toContainText('结果待核对');
  expect(keys).toHaveLength(3); expect(new Set(keys).size).toBe(3);
  expect(JSON.stringify(await page.evaluate(() => ({ ...sessionStorage, ...localStorage })))).not.toContain('合成风险访客');
  await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  expect(keys).toHaveLength(4); expect(keys[3]).toBe(keys[2]); expect(bodies[3]).toEqual(bodies[2]);
  expect((await riskLatest(page, order.id)).stays).toHaveLength(1);
  expect((await riskCards(page, f.old.id))[0]).toMatchObject({ id: f.card.id, state: 'LOST' }); expect(errors).toEqual([]);
});
test('KEY-09 Q11 STAY-01：按房批量入住逐项核对旧卡，未确认保持待入住', async ({ page }) => {
  await login(page); const printed = syntheticPrintedCardNumber(test.info(), 9002), f = await riskSetup(page, printed), order = await riskOrder(page);
  const placed = ReservationResponseSchema.parse(await acknowledgeSetupRisk(page, '/reservations/' + order.id + '/allocation/commit', await riskPlacement(page, order, f.rooms[0]!.id))).reservation;
  await page.goto('/reservations/' + order.id); await page.getByText('按房间批量办理', { exact: true }).click();
  await page.getByLabel('选择 ' + placed.stays[0]!.buildingName + '/合成旧卡房 批量办理', { exact: true }).check(); await page.getByRole('button', { name: '确认所选房间入住', exact: true }).click();
  await review(page, '办理入住', printed); expect((await riskLatest(page, order.id)).stays[0]!.status).toBe('RESERVED');
  await confirm(page, '办理入住'); await expect(page.getByTestId('stay-' + placed.stays[0]!.id)).toContainText('在住 1 人');
  expect(await riskCards(page, f.old.id)).toEqual([f.card]);
});
test('KEY-09 Q11 STAY-04：换入有旧卡房间须明确核对，不改原卡事实', async ({ page }) => {
  await login(page); const printed = syntheticPrintedCardNumber(test.info(), 9003), f = await riskSetup(page, printed), order = await riskOrder(page);
  const placed = ReservationResponseSchema.parse(await riskWriteOk(page, '/reservations/' + order.id + '/allocation/commit', await riskPlacement(page, order, f.rooms[1]!.id))).reservation;
  const stay = placed.stays[0]!;
  await riskWriteOk(page, '/reservations/' + order.id + '/stays/check-in', { expectedVersion: placed.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }], occurrence: { kind: 'NOW' } });
  await page.goto('/reservations/' + order.id); await page.getByTestId('stay-' + stay.id).getByRole('button', { name: '换房', exact: true }).click();
  await page.getByLabel('目标房间', { exact: true }).selectOption(f.rooms[0]!.id); await page.getByLabel('办理原因', { exact: true }).fill('合成核对旧卡后换房');
  await page.getByRole('button', { name: '核查换房', exact: true }).click(); await expect(page.getByTestId('stay-preview')).toContainText('可以确认');
  await page.getByRole('button', { name: '确认换房', exact: true }).click(); await review(page, '换房', printed);
  expect((await riskLatest(page, order.id)).stays[0]!.status).toBe('IN_HOUSE');
  await confirm(page, '换房'); await expect(page.getByTestId('stay-' + stay.id)).toContainText('已换房');
  expect((await riskLatest(page, order.id)).stays.some(row => row.roomId === f.rooms[0]!.id && row.status === 'IN_HOUSE')).toBe(true);
  expect(await riskCards(page, f.old.id)).toEqual([f.card]);
});
test('KEY-09 Q11 TEAM-04：团队加房旧卡核对不改变团队名单', async ({ page }) => {
  await login(page); const printed = syntheticPrintedCardNumber(test.info(), 9004), f = await riskSetup(page, printed), order = await riskOrder(page, 'TEAM');
  await page.goto('/reservations/' + order.id); await page.getByRole('button', { name: '给本团加房', exact: true }).click(); await page.getByRole('button', { name: '手动添加团队房间', exact: true }).click();
  await page.getByLabel('团队第 1 间房间', { exact: true }).selectOption(f.rooms[0]!.id); await page.getByLabel('团队第 1 间性别', { exact: true }).selectOption('MALE');
  await page.getByRole('button', { name: '核查新增房间', exact: true }).click(); await expect(page.getByTestId('team-room-preview')).toContainText('新增房间可以确认');
  await page.getByRole('button', { name: '确认新增 1 间房', exact: true }).click(); await review(page, '团队加房', printed);
  expect((await riskLatest(page, order.id)).stays).toHaveLength(0); await confirm(page, '团队加房');
  await expect(page.getByRole('status').filter({ hasText: '已增加 1 间房' })).toBeVisible();
  const saved = await riskLatest(page, order.id); expect(saved.stays).toHaveLength(1); expect(saved.members).toEqual(order.members); expect(await riskCards(page, f.old.id)).toEqual([f.card]);
});
test('KEY-09 Q11 RES-02：散客一步入住取消风险后保留草稿，再确认才建单入住', async ({ page }) => {
  await login(page); const printed = syntheticPrintedCardNumber(test.info(), 9005), f = await riskSetup(page, printed), draft = await riskDraft(page);
  await page.goto('/reservations/drafts/' + draft.id); await page.getByRole('checkbox', { name: '散客一步办完：建单、分房与入住一并提交' }).check(); await choosePersonRoom(page, f.rooms[0]!.id, false);
  await page.getByRole('button', { name: '确认一步办完', exact: true }).click(); await review(page, '散客一步入住', printed);
  await expect(page.getByLabel('计划离开', { exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '返回修改，暂不继续', exact: true }).click(); await expect(page.getByTestId('card-risk-confirmation')).toHaveCount(0);
  await page.getByRole('button', { name: '确认一步办完', exact: true }).click(); await review(page, '散客一步入住', printed);
  await confirm(page, '散客一步入住'); await expect(page.getByRole('heading', { name: '预订详情', exact: true })).toBeVisible(); await expect(page.locator('.stay-list')).toContainText('已入住');
  expect((await riskLatest(page, page.url().split('/').at(-1)!)).stays).toHaveLength(1); expect(await riskCards(page, f.old.id)).toEqual([f.card]);
});
