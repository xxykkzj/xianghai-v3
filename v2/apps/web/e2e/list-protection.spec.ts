import { expect, test, type Page } from '@playwright/test';
import { KeyCardsResponseSchema, NotificationResponseSchema, NotificationsResponseSchema, SessionResponseSchema, type Notification } from '@hms/contracts';
import { reportLogin } from './helpers/reports.js';
import { syntheticCardIdentityFixture } from './card-fixtures';

const firstId = '00000290-0000-4000-8000-000000000001';
const secondId = '00000290-0000-4000-8000-000000000002';
function notification(id: string, reference: string): Notification {
  return NotificationResponseSchema.parse({ notification: {
    id, version: 1, topic: 'CHECK_IN', state: 'FAILED', phase: 'COMPLETE', businessReference: reference,
    recipients: [{ staffId: '00000000-0000-4000-8000-000000000002', outcome: 'FAILED', safeCode: 'TEMPORARY_FAILURE', read: null }],
    recipientCount: 1, acceptedCount: 0, succeededCount: 0, failedCount: 1, unknownCount: 0, skippedCount: 0,
    attemptCount: 1, nextAttemptAt: null, lastSafeErrorCode: null,
    createdAt: '2026-10-11T00:00:00+08:00', updatedAt: '2026-10-11T00:00:00+08:00',
  } }).notification;
}
async function listFixture(page: Page) {
  const first = notification(firstId, '合成通知甲'), second = notification(secondId, '合成通知乙');
  const list = NotificationsResponseSchema.parse({ notifications: [first, second], nextCursor: null });
  await page.route('**/api/notifications?**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/notifications' || url.searchParams.get('limit') !== '50') { await route.continue(); return; }
    await route.fulfill({ json: list });
  });
  return { first, second };
}
const notificationRow = (page: Page, id: string) => page.locator(`[data-notification-id="${id}"]`);

test('NTF-02 切换投递详情读取失败后不保留上一条的可重试上下文', async ({ page }) => {
  await reportLogin(page);
  const { first, second } = await listFixture(page);
  await page.route(`**/api/notifications/${firstId}`, route => route.fulfill({ json: { notification: first } }));
  await page.route(`**/api/notifications/${secondId}`, route => route.abort('connectionfailed'), { times: 1 });
  const retries: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/api\/notifications\/[^/]+\/retry$/.test(new URL(request.url()).pathname)) retries.push(request.url()); });
  await page.goto('/notifications');
  await notificationRow(page, firstId).getByRole('button', { name: '查看投递记录', exact: true }).click();
  await expect(page.getByTestId('notification-detail')).toContainText('合成通知甲');
  await expect(page.getByRole('button', { name: '重试明确失败的接收人', exact: true })).toBeEnabled();
  await notificationRow(page, secondId).getByRole('button', { name: '查看投递记录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('CONNECTION_INTERRUPTED');
  await expect(page.getByTestId('notification-detail')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重试明确失败的接收人', exact: true })).toHaveCount(0);
  expect(retries).toEqual([]);
  await page.route(`**/api/notifications/${secondId}`, route => route.fulfill({ json: { notification: second } }));
  await notificationRow(page, secondId).getByRole('button', { name: '查看投递记录', exact: true }).click();
  await expect(page.getByTestId('notification-detail')).toContainText('合成通知乙');
  await expect(page.getByTestId('notification-detail')).not.toContainText('合成通知甲');
  await expect(page.getByRole('button', { name: '重试明确失败的接收人', exact: true })).toBeEnabled();
  expect(retries).toEqual([]);
});

test('NTF-02 上一条迟到读取不能覆盖新投递记录，失败后仍清除详情', async ({ page }) => {
  await reportLogin(page);
  const { first, second } = await listFixture(page);
  let release = () => {}, entered = () => {}, finished = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  const settled = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/notifications/${firstId}`, async route => {
    entered(); await gate;
    try { await route.fulfill({ json: { notification: first } }); }
    catch { /* Superseding the read aborts its original browser request. */ }
    finally { finished(); }
  });
  await page.route(`**/api/notifications/${secondId}`, route => route.fulfill({ json: { notification: second } }));
  await page.goto('/notifications');
  try {
    await notificationRow(page, firstId).getByRole('button', { name: '查看投递记录', exact: true }).click();
    await arrived;
    await notificationRow(page, secondId).getByRole('button', { name: '查看投递记录', exact: true }).click();
    await expect(page.getByTestId('notification-detail')).toContainText('合成通知乙');
    release(); await settled;
    await expect(page.getByTestId('notification-detail')).not.toContainText('合成通知甲');
    await page.route(`**/api/notifications/${secondId}`, route => route.abort('connectionfailed'), { times: 1 });
    await page.getByRole('button', { name: '查询原投递结果', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('CONNECTION_INTERRUPTED');
    await expect(page.getByTestId('notification-detail')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '重试明确失败的接收人', exact: true })).toHaveCount(0);
  } finally { release(); }
});

test('KEY-09 房卡新读取失败冻结旧行的新登记，原UUID核对入口独立保留', async ({ page }) => {
  await reportLogin(page, '合成前台');
  const fixture = syntheticCardIdentityFixture(test.info().project.name);
  const cards = KeyCardsResponseSchema.parse(await (await page.request.get('/api/key-cards')).json()).cards;
  const card = cards.find(value => value.id === fixture.deviceId)!;
  expect(card.state).toBe('ISSUED');
  await page.goto(`/key-cards?stay=${card.stayId}`);
  const row = page.getByTestId(`key-card-${card.id}`), start = row.getByRole('button', { name: '登记已收卡', exact: true });
  await expect(start).toBeEnabled();
  const writes: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/key-cards/')) writes.push(request.url()); });
  await page.route('**/api/key-cards?**', route => route.abort('connectionfailed'));
  await page.getByRole('button', { name: '刷新房卡清单', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('CONNECTION_INTERRUPTED');
  await expect(start).toBeDisabled(); expect(writes).toEqual([]);
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  const key = crypto.randomUUID(), storageKey = `hms:reservation-operation:${session.staff.id}:key-cards`;
  await page.evaluate(({ storageKey, key }) => sessionStorage.setItem(storageKey, key), { storageKey, key });
  await page.reload();
  const recover = page.getByRole('button', { name: '用原请求核对', exact: true });
  await expect(recover).toBeVisible();
  const receipt = page.waitForResponse(response => new URL(response.url()).pathname === `/api/reservation-operations/${key}` && response.request().method() === 'GET');
  const sealed = page.waitForResponse(response => new URL(response.url()).pathname === `/api/reservation-operations/${key}/abandon-card` && response.request().method() === 'POST');
  await recover.click(); const response = await receipt;
  expect(response.ok()).toBe(true); expect(await response.json()).toMatchObject({ state: 'NOT_FOUND' });
  const sealResponse = await sealed;
  expect(sealResponse.request().headers()['idempotency-key']).toBe(key);
  expect(sealResponse.ok()).toBe(true);
  expect(await sealResponse.json()).toMatchObject({ state: 'COMPLETED', status: 409, body: { code: 'OPERATION_ABANDONED' } });
  await expect(page.getByRole('alert').filter({ hasText: '上次操作没有送达，请重新办理' })).toBeVisible();
  await expect(recover).toHaveCount(0);
  expect(await page.evaluate(storageKey => sessionStorage.getItem(storageKey), storageKey)).toBeNull();
  expect(writes).toEqual([]);
});
