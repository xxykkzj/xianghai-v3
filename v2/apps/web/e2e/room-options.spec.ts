import { expect, test } from '@playwright/test';
import { BuildingResponseSchema, CardBatchResponseSchema, FloorResponseSchema, RoomResponseSchema, RoomTypeResponseSchema } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';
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

testWithShots('LED-01 LED-02 批次加房回车跳过已有和已选房号，仍可继续选房', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page);
  const suffix = crypto.randomUUID().slice(0, 8);
  const { roomType } = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', {
    name: '合成加房房型' + suffix, defaultBedCount: 2, genderPolicy: 'MALE', referencePriceCents: null,
  }));
  async function addFloor(name: string) {
    const { building } = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', { name, keyMode: 'MANUAL' }));
    const { floor } = FloorResponseSchema.parse(await reportWrite(page, '/floors', {
      buildingId: building.id, name: '合成一层', sortOrder: 1,
    }));
    return async (number: string) => {
      const { room } = RoomResponseSchema.parse(await reportWrite(page, '/rooms', {
        buildingId: building.id, floorId: floor.id, roomTypeId: roomType.id, kind: 'GUEST',
        number, bedCount: 2, genderPolicyOverride: null, lockCode: null, tags: [], position: null,
      }));
      return { id: room.id, joined: name + number, label: name + '/' + number };
    };
  }
  const east = await addFloor('合成东楼' + suffix);
  const west = await addFloor('合成西楼' + suffix);
  const existing = await east('102');
  const similar = await east('1020');
  const other = await west('102');
  const recipientName = '合成加房' + suffix;
  const { batch } = CardBatchResponseSchema.parse(await reportWrite(page, '/card-batches', {
    recipientName, purpose: 'VISITOR', cardCount: 1, expiresOn: new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10),
    rooms: [{ roomId: existing.id }],
  }));
  const ledger = page.getByTestId('card-ledger');
  const search = ledger.getByLabel('领卡人、团队或楼栋房号');
  await search.fill(recipientName);
  await search.press('Enter');
  await ledger.getByTestId('ledger-batch-' + batch.id).getByRole('button', { name: '详情', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '批次详情' });
  await detail.getByRole('button', { name: '添加房间', exact: true }).click();
  const room = detail.getByLabel('房号', { exact: true });
  const options = detail.getByRole('listbox', { name: '匹配的房间' });
  const save = detail.getByRole('button', { name: '保存房间', exact: true });
  let writes = 0;
  const endpoint = '/api/card-batches/' + batch.id + '/rooms';
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === endpoint) writes++;
  });

  await room.fill(existing.joined);
  await expect(detail.getByRole('status').filter({ hasText: '本批已登记' })).toContainText(existing.label);
  await expect(options.getByText(similar.label, { exact: true })).toHaveCount(0);
  await room.press('Enter');
  await expect(room).toHaveValue(existing.joined);

  await room.fill('102');
  await expect(options.getByText(other.label, { exact: true })).toBeVisible();
  await room.fill(other.joined);
  await room.press('Enter');
  await expect(room).toHaveValue(other.label + '，');
  const repeated = other.label + '，' + other.joined;
  await room.fill(repeated);
  await expect(save).toBeEnabled();
  await room.press('Enter');
  await expect(detail.getByRole('status').filter({ hasText: '可继续输入其他房间' })).toContainText(other.label);
  await expect(room).toHaveValue(repeated);
  expect(writes).toBe(0);
  await shot(page, 'room-options-duplicate.png');

  await room.fill(other.label + '，' + similar.joined);
  await expect(options.getByText(similar.label, { exact: true })).toBeVisible();
  await room.press('Enter');
  await expect(room).toHaveValue(other.label + '，' + similar.label + '，');
  await save.click();
  await expect(detail.getByRole('listitem').filter({ hasText: other.label })).toBeVisible();
  await expect(detail.getByRole('listitem').filter({ hasText: similar.label })).toBeVisible();
  expect(writes).toBe(1);
});
