import { expect, test } from '@playwright/test';
import { reportLogin } from './helpers/reports.js';
import { shot, testWithShots } from './helpers/shots.js';

testWithShots('LED-01 LED-02 INV-04 登记时读取跨楼房源，继续输入不再请求', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page, '合成前台');
  const open = page.getByTestId('card-ledger').getByRole('button', { name: '登记房卡', exact: true });
  const form = page.getByRole('dialog', { name: '登记房卡', exact: true });
  const room = form.getByLabel('房号', { exact: true });
  const options = form.getByRole('listbox', { name: '匹配的房间' });
  let requests = 0;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && /^\/api\/(buildings|buildings\/[^/]+\/floors|floors\/[^/]+\/rooms|room-options)$/.test(path)) requests++;
  });

  for (let sample = 1; sample <= 3; sample++) {
    await open.click();
    await expect(room).toBeEnabled();
    requests = 0;
    // 在页面内计时，避免把 Playwright 等待断言的轮询间隔算进去。
    await room.evaluate(input => {
      const list = document.getElementById(input.getAttribute('aria-controls')!)!;
      input.addEventListener('focus', () => performance.mark('room-focus'), { once: true });
      const observer = new MutationObserver(() => {
        if (!list.firstElementChild?.getClientRects().length) return;
        performance.measure('first-room', 'room-focus');
        observer.disconnect();
      });
      observer.observe(list, { childList: true, attributes: true });
    });
    await room.fill('A101');
    await expect(options.getByText('合成演练A楼/A101', { exact: true })).toBeVisible();
    const ms = await page.evaluate(() => performance.getEntriesByName('first-room').at(-1)!.duration);
    const first = requests;
    console.log(`[LED-01] sample=${sample} requests=${first} first-room-ms=${ms.toFixed(1)}`);
    expect(first).toBe(1);
    if (sample === 1) await shot(page, 'room-options.png');
    await room.fill('B101');
    await expect(options.getByText('合成演练B楼/B101', { exact: true })).toBeVisible();
    await expect(options.getByText('合成演练A楼/A101', { exact: true })).toHaveCount(0);
    expect(requests).toBe(first);
    await form.locator('.el-drawer__close-btn').click();
    await expect(form).toBeHidden();
  }

  await page.route('**/api/room-options?*', route => route.abort(), { times: 1 });
  await open.click();
  await room.fill('A101');
  const retry = form.getByRole('button', { name: '重读房源', exact: true });
  await expect(retry).toBeVisible();
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/room-options?*', async route => {
    await delayed;
    await route.continue();
  }, { times: 1 });
  await retry.click();
  await room.fill('B101');
  await room.press('Enter');
  await expect(form.getByRole('status').filter({ hasText: '正在读取房源' }).first()).toBeVisible();
  release();
  await expect(options.getByText('合成演练B楼/B101', { exact: true })).toBeVisible();
  await expect(options.getByText('合成演练A楼/A101', { exact: true })).toHaveCount(0);
  await expect(room).toHaveValue('B101');
});
