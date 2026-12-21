import { shot, takingShots, testWithShots } from './helpers/shots.js';
import { createRequire } from 'node:module';
import { expect, test, type Page, type Request } from '@playwright/test';
import {
  BuildingResponseSchema, CardBatchListSchema, CardBatchResponseSchema, createApiError, FloorResponseSchema,
  ReservationResponseSchema, RoomResponseSchema, RoomTypeResponseSchema, TaskPageSchema,
} from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';
import { logout } from './helpers/session.js';
import { syntheticPrintedCardNumber } from './card-fixtures.js';

const ledger = (page: Page) => page.getByTestId('card-ledger');
const batchRow = (page: Page, id: string) => ledger(page).getByTestId('ledger-batch-' + id);
const unique = (label: string) => '合成' + label + crypto.randomUUID().slice(0, 8);
const ledgerPath = '/card-batches';
function tomorrow() {
  const date = new Date(Date.now() + 8 * 3600000);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

async function batches(page: Page, q: string, status = 'all') {
  return CardBatchListSchema.parse(await reportWrite(page, ledgerPath + '/search', { q, status })).items;
}

async function createBatch(page: Page, name: string, data: object = {}) {
  return CardBatchResponseSchema.parse(await reportWrite(page, ledgerPath, {
    recipientName: name, purpose: 'VISITOR', cardCount: 3, expiresOn: tomorrow(), ...data,
  })).batch;
}

async function findBatch(page: Page, name: string) {
  const search = ledger(page).getByLabel('领卡人、团队或楼栋房号');
  await search.fill(name);
  await search.press('Enter');
  await expect(ledger(page).getByText(name, { exact: true })).toBeVisible();
}

async function createRoom(page: Page, prefix: string, number: string, keyMode: 'MANUAL' | 'DEVICE' = 'MANUAL', genderPolicy: 'MALE' | 'ANY' = 'MALE') {
  const building = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', {
    name: unique(prefix), keyMode: 'MANUAL',
  })).building;
  const floor = FloorResponseSchema.parse(await reportWrite(page, '/floors', {
    buildingId: building.id, name: '合成台账一层', sortOrder: 1,
  })).floor;
  const type = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', {
    name: unique('台账房型'), defaultBedCount: 2, genderPolicy, referencePriceCents: null,
  })).roomType;
  const room = RoomResponseSchema.parse(await reportWrite(page, '/rooms', {
    buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number,
    bedCount: 2, genderPolicyOverride: null,
    lockCode: keyMode === 'DEVICE' ? 'SYNTH-' + building.id.slice(0, 8) : null, tags: [], position: null,
  })).room;
  if (keyMode === 'DEVICE') {
    await reportWrite(page, '/buildings/' + building.id, {
      name: building.name, keyMode, expectedVersion: building.version,
    }, 'PUT');
  }
  return { roomId: room.id, floorId: floor.id, buildingName: building.name, label: building.name + '/' + number };
}

testWithShots('LED-02 LED-03 LED-04 LED-05 跨栋提示回车选房与按楼栋搜索，到期收回全部默认离店并刷新历史', async ({ page, browser }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 960 });
  await reportLogin(page);
  const east = await createRoom(page, '东楼', '102', 'MANUAL', 'ANY');
  const west = await createRoom(page, '西楼', '102');
  await logout(page);
  await reportLogin(page, '合成前台');
  const name = unique(takingShots() ? '代领' : '当日到期');
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const roomLabel = east.buildingName + ' 102';
  const historyPanel = page.getByTestId('stay-history-search');
  const searchHistory = historyPanel.getByLabel('搜索姓名或楼栋房号');
  const historyResults = historyPanel.getByTestId('stay-history-results');
  const historyRow = historyResults.locator('[data-history-id]').filter({ hasText: roomLabel }).filter({ hasText: name });
  const stays = historyPanel.getByRole('button', { name: /^实际入住 / });
  await searchHistory.fill(roomLabel);
  await expect(historyPanel.getByText('没有符合条件的入住或领卡记录。')).toBeVisible();
  await stays.click();
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      for (const drawer of document.querySelectorAll('.detail-drawer')) {
        if (drawer.getClientRects().length && drawer.textContent?.includes('房卡风险核对')) {
          document.body.dataset['riskFlash'] = 'true';
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡', exact: true });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('到期日', { exact: true }).fill(today);
  const room = form.getByLabel('房号', { exact: true });
  const save = form.getByRole('button', { name: '保存登记' });
  const missing = form.getByRole('button', { name: /未找到房间/ });
  await room.fill('合成不存在的房间');
  await expect(form.getByRole('status').filter({ hasText: '正在读取房源' })).toHaveCount(0);
  await expect(save).toBeEnabled();
  await expect(missing).toHaveCount(0);
  await room.press('Enter');
  await expect(missing).toBeVisible();
  await room.fill('另一间合成不存在的房间');
  await expect(missing).toHaveCount(0);
  await room.press('Tab');
  await expect(missing).toBeVisible();
  await missing.click();
  await expect(room).toBeFocused();
  await room.fill('102');
  const list = form.getByRole('listbox', { name: '匹配的房间' });
  const option = list.getByRole('option').filter({ hasText: east.label });
  await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await expect(option).toContainText('可入住');
  await expect(list.getByRole('option').filter({ hasText: west.label })).toContainText('可入住');
  await expect(save).toBeDisabled();
  await shot(page, 'card-ledger-rooms.png');
  await room.fill(east.buildingName);
  await expect(list.getByRole('option')).toHaveCount(1);
  await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await room.press('Enter');
  await expect(room).toHaveValue(east.label + '，');
  await expect(list).toBeHidden();
  await expect(room).toBeFocused();
  await room.pressSequentially('102');
  await expect(list.getByRole('option').filter({ hasText: west.label })).toBeVisible();
  await expect(list.getByRole('option').filter({ hasText: east.label })).toHaveCount(0);
  await room.fill(east.label.replace('/', ' ／ '));
  await expect(list).toBeHidden();
  await expect(save).toBeDisabled();
  await form.getByRole('button', { name: /请选择.*入住性别/ }).click();
  await expect(form.getByLabel(/入住性别/)).toBeFocused();
  await expect(form.getByLabel(/入住性别/)).toHaveValue('');
  await expect(form.locator('select[name^="gender-"] option:checked')).toHaveText('请选择');
  await form.getByLabel(/入住性别/).selectOption('FEMALE');
  await save.click();
  await expect(form).toBeHidden();
  await expect(historyRow.getByText('在住', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(historyRow).toContainText(`领卡人 ${name}，住客未登记`);
  await expect(searchHistory).toHaveValue(roomLabel);
  await expect(stays).toHaveAttribute('aria-pressed', 'true');
  await expect(ledger(page).getByTestId('card-ledger-receipt')).toHaveCount(0);
  const [batch] = await batches(page, name, 'in_use');
  expect(batch).toMatchObject({ expiresOn: today, rooms: [{ roomId: east.roomId, gender: 'FEMALE', canDepart: true }] });
  const search = ledger(page).getByLabel('领卡人、团队或楼栋房号');
  await search.fill(east.buildingName + '102');
  await search.press('Enter');
  const row = batchRow(page, batch!.id);
  await row.scrollIntoViewIfNeeded();
  await expect(row).toContainText(east.label);
  const cell = row.locator('td').filter({ hasText: east.label }).locator('.data-table-value');
  await expect.poll(() => cell.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  await shot(page, 'card-ledger-desktop.png');
  await test.step('用台账房间 ID 只查东楼同号房', async () => {
    await row.getByRole('button', { name: '详情', exact: true }).click();
    const detail = page.getByRole('dialog', { name: '批次详情', exact: true });
    const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/people/stay-history/search'
      && response.request().method() === 'POST' && response.request().postDataJSON().roomId === east.roomId);
    await detail.getByRole('button', { name: '查本房历史 ' + east.label, exact: true }).click();
    expect((await read).ok()).toBe(true);
    await expect(detail).toBeHidden();
    await expect(historyRow).toBeVisible();
    await expect(historyResults).not.toContainText(west.buildingName);
    await expect(historyPanel.getByText(east.label, { exact: true })).toBeVisible();
    await expect(searchHistory).toHaveValue('');
    await shot(page, 'card-ledger-history-room-id.png');
    await searchHistory.fill(east.label);
    await stays.click();
    await expect(historyRow).toContainText(`领卡人 ${name}，住客未登记`);
  });
  await row.getByRole('button', { name: '收回', exact: true }).click();
  const collect = page.getByRole('dialog', { name: '收回房卡' });
  const depart = collect.getByRole('checkbox', { name: '同时办理离店' });
  const all = collect.getByRole('radio', { name: /收回全部/ });
  await expect(all).toBeChecked();
  await expect(depart).toBeChecked();
  await shot(page, 'card-ledger-return.png');
  await collect.getByRole('radio', { name: '部分收回' }).check();
  await expect(depart).not.toBeChecked();
  await all.check();
  await expect(depart).toBeChecked();
  await expect(collect.getByRole('checkbox', { name: east.label })).toBeChecked();
  await collect.getByRole('button', { name: '确认收回并离店' }).click();
  await expect(collect).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-risk-flash', 'true');
  expect((await batches(page, name, 'returned'))[0]?.rooms[0]?.departed).toBe(true);
  await expect(historyRow.getByText('已离店', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(searchHistory).toHaveValue(east.label);
  await expect(stays).toHaveAttribute('aria-pressed', 'true');
  await test.step('台账无匹配时复用首页历史，按原批次只读查看', async () => {
    const urls: string[] = [];
    const recordUrl = (request: Request) => { urls.push(request.url()); };
    page.on('request', recordUrl);
    const filtered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/card-batches/search');
    await search.fill(name);
    await search.press('Enter');
    const result = await filtered;
    expect(result.status()).toBe(200);
    expect(result.request().method()).toBe('POST');
    expect(result.request().postDataJSON()).toMatchObject({ q: name, status: 'in_use' });
    expect(new URL(result.url()).search).toBe('');
    const fallback = ledger(page).getByRole('button', { name: '到入住历史搜索', exact: true });
    await expect(fallback).toBeVisible();
    const read = page.waitForResponse(response => new URL(response.url()).pathname === '/api/people/stay-history/search'
      && response.request().method() === 'POST' && response.request().postDataJSON().q === name);
    await fallback.click();
    const historyResponse = await read;
    page.off('request', recordUrl);
    expect(historyResponse.ok()).toBe(true);
    expect(new URL(historyResponse.url()).search).toBe('');
    expect(decodeURIComponent(urls.join('\n'))).not.toContain(name);
    await expect(searchHistory).toHaveValue(name);
    await expect(historyRow).toContainText(`领卡人 ${name}，住客未登记`);
    await expect(page).toHaveURL(/\/$/u);
    expect(await page.evaluate(() => JSON.stringify([history.state, { ...localStorage }, { ...sessionStorage }]))).not.toContain(name);
    await historyRow.getByRole('button', { name: '查看详情', exact: true }).click();
    const originalDetail = page.getByRole('dialog', { name: '入住历史详情', exact: true });
    const readBatch = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api/card-batches'
        && url.searchParams.get('batchId') === batch!.id && url.searchParams.get('status') === 'all';
    });
    await originalDetail.getByRole('button', { name: '查看批次', exact: true }).click();
    expect((await readBatch).ok()).toBe(true);
    const preview = page.getByRole('dialog', { name: '批次详情（只读）', exact: true });
    await expect(preview.getByTestId('card-batch-preview')).toContainText(name);
    await expect(preview.getByRole('button', { name: /收回|移除|添加房间|补记/ })).toHaveCount(0);
    await shot(page, 'card-ledger-history-batch-preview.png');
    await preview.getByRole('button', { name: '返回入住历史详情', exact: true }).click();
    await expect(originalDetail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(originalDetail).toBeHidden();
    await searchHistory.fill('');
    await expect(historyResults).toHaveCount(0);
  });

  await test.step('另一桌离店后，按同一领卡人转查全部历史只重读一次', async () => {
    const repeatName = unique('原词转查');
    const repeatBatch = await createBatch(page, repeatName, {
      purpose: 'GUEST', cardCount: 1, expiresOn: today, rooms: [{ roomId: west.roomId, gender: 'MALE' }],
    });
    const link = repeatBatch.rooms[0]!;
    expect(link).toMatchObject({ roomId: west.roomId, canDepart: true, stayId: expect.any(String), stayVersion: expect.any(Number) });
    const repeatRow = historyResults.locator('[data-history-id]').filter({ hasText: repeatName });
    const allHistory = historyPanel.getByRole('button', { name: /^全部 /u });
    const inHouse = repeatRow.getByText('在住', { exact: true });
    await searchHistory.fill(repeatName);
    await expect(allHistory).toHaveAttribute('aria-pressed', 'true');
    await expect(inHouse).toBeVisible();

    const other = await browser.newPage({ baseURL: new URL(page.url()).origin });
    try {
      await reportLogin(other);
      const returned = CardBatchResponseSchema.parse(await reportWrite(other, `${ledgerPath}/${repeatBatch.id}/returns`, {
        count: repeatBatch.cardCount, expectedReturnedCount: repeatBatch.returnedCount,
        confirmDeparture: true, departureLinkIds: [link.linkId], expectedStayVersions: { [link.stayId!]: link.stayVersion },
      }));
      expect(returned).toMatchObject({ batch: { returnedCount: repeatBatch.cardCount }, departedRooms: [{ roomId: west.roomId }] });
    } finally {
      await other.close();
    }
    await expect(inHouse).toBeVisible();

    const filtered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/card-batches/search'
      && response.request().method() === 'POST' && response.request().postDataJSON().q === repeatName);
    await search.fill(repeatName);
    await search.press('Enter');
    const ledgerResult = await filtered;
    expect(ledgerResult.ok()).toBe(true);
    expect(ledgerResult.request().postDataJSON()).toMatchObject({ q: repeatName, status: 'in_use' });
    expect(CardBatchListSchema.parse(await ledgerResult.json()).total).toBe(0);

    const reads: Request[] = [];
    const recordRead = (request: Request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/people/stay-history/search') reads.push(request);
    };
    page.on('request', recordRead);
    try {
      await ledger(page).getByRole('button', { name: '到入住历史搜索', exact: true }).click();
      await expect(repeatRow.getByText('已离店', { exact: true })).toBeVisible();
      await expect(searchHistory).toHaveValue(repeatName);
      await expect(allHistory).toHaveAttribute('aria-pressed', 'true');
      await repeatRow.scrollIntoViewIfNeeded();
      await shot(page, 'card-history-repeat-search.png');
      expect(reads).toHaveLength(1);
      const historyQuery = reads[0]!.postDataJSON();
      expect(historyQuery).toMatchObject({ q: repeatName, kind: 'all' });
      expect(historyQuery).not.toHaveProperty('after');
    } finally {
      page.off('request', recordRead);
    }
    await searchHistory.fill('');
    await expect(historyResults).toHaveCount(0);
  });

  const nav = page.getByRole('navigation', { name: '工作导航', exact: true });
  await test.step('从离店回执打开原房间的清扫任务', async () => {
    const receipt = ledger(page).getByTestId('card-ledger-receipt');
    await receipt.getByRole('button', { name: '查看清扫 ' + east.label, exact: true }).click();
    const detail = page.getByRole('dialog', { name: roomLabel, exact: true });
    const cleaning = detail.getByRole('link', { name: '清扫待处理 · 尚未领取', exact: true });
    await expect(cleaning).toBeVisible();
    if (!takingShots()) return;
    await shot(page, 'card-ledger-cleaning-handoff.png');
    await cleaning.click();
    const task = page.getByTestId('task-detail');
    await expect(task.getByRole('heading', { name: '102 · 清扫', exact: true })).toBeVisible();
    await expect(task).toContainText(east.buildingName);
    await expect(page.getByTestId('task-room-state')).toContainText('当前房态：待清扫');
  });

  if (!takingShots()) return;
  await nav.getByRole('link', { name: '入住历史', exact: true }).click();
  for (const { step, query, filename } of [
    { step: '按领卡人查询同一笔登记', query: name, filename: 'stay-history-by-name.png' },
    { step: '按楼栋房号查询同一笔登记', query: roomLabel, filename: 'stay-history-by-room.png' },
  ]) {
    await test.step(step, async () => {
      const searched = page.waitForResponse(response => new URL(response.url()).pathname === '/api/people/stay-history/search'
        && response.request().method() === 'POST' && response.request().postDataJSON().q === query);
      await searchHistory.fill(query);
      expect((await searched).ok()).toBe(true);
      await expect(historyRow).toBeVisible();
      await shot(page, filename);
    });
  }
});

testWithShots('LED-01 LED-02 前台直接登记跨栋同号两间房，整房入住并追溯关联住宿段已有单卡', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await reportLogin(page);
  const number = unique('房号');
  const east = await createRoom(page, '东楼', number);
  const west = await createRoom(page, '西楼', number);
  await createBatch(page, unique('旧卡未收'), {
    rooms: [{ roomId: east.roomId }, { roomId: west.roomId }], registerOnly: true,
  });
  await logout(page);
  await reportLogin(page, '合成前台');
  const name = unique('访客领卡');
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡', exact: true });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('卡数').fill('2');
  await form.getByLabel('房号', { exact: true }).fill(number);
  await expect(form.getByText(/有重号，请指定楼栋/)).toBeVisible();
  await expect(form.getByRole('button', { name: '保存登记' })).toBeDisabled();
  await form.getByLabel('房号', { exact: true }).fill(east.label + '，' + west.label);
  await expect(form.getByRole('button', { name: '保存登记' })).toBeEnabled();
  await shot(page, 'visitor-registration.png');
  await form.getByRole('button', { name: '保存登记' }).click();
  const risk = form.getByTestId('card-risk-confirmation');
  const check = risk.getByRole('checkbox');
  for (const room of [east, west]) {
    await expect(risk.getByTestId('card-risk-room-' + room.roomId).getByRole('heading')).toHaveText('房间 ' + room.label);
    await expect(check).toHaveAccessibleName(new RegExp(room.label));
  }
  await check.check();
  await risk.getByRole('button', { name: '确认风险并继续登记房卡' }).click();
  await expect(form).toBeHidden();
  const [batch] = await batches(page, name, 'in_use');
  expect(batch).toMatchObject({ headcount: null, cardCount: 2, returnedCount: 0, cardNumbers: [], needsReview: false });
  expect(batch!.rooms.map(room => room.roomId).sort()).toEqual([east.roomId, west.roomId].sort());
  const link = batch!.rooms.find(room => room.roomId === east.roomId)!;
  const reservation = ReservationResponseSchema.parse(await (await page.request.get('/api/reservations/' + link.reservationId)).json()).reservation;
  const stay = reservation.stays.find(item => item.id === link.stayId)!;
  expect(stay).toMatchObject({ roomId: east.roomId, status: 'IN_HOUSE', allocationMode: 'EXCLUSIVE' });
  expect(reservation.members).toEqual([]);
  await findBatch(page, name);
  const row = batchRow(page, batch!.id);
  await expect(row).toContainText('未登记');
  await expect(row).toContainText('2 / 2');
  await row.getByRole('button', { name: '详情' }).click();
  const details = page.getByRole('dialog', { name: '批次详情' });
  const trace = details.getByRole('listitem').filter({ hasText: east.label }).getByRole('link', { name: '查已有单卡' });
  await expect(trace).toHaveAttribute('href', /\/key-cards\?stay=/);
  const printedNumber = syntheticPrintedCardNumber(test.info(), 2602);
  await reportWrite(page, '/reservations/' + reservation.id + '/stays/' + stay.id + '/manual-cards', {
    expectedVersion: reservation.version, expectedStayVersion: stay.version,
    cards: [{
      printedCardNumber: printedNumber, issueKind: 'NEW', validFrom: stay.during.from + 'T00:00:00+08:00',
      validUntil: batch!.expiresOn + 'T12:00:00+08:00', confirmedPrepared: true, replacesCardId: null,
    }],
    occurrence: { kind: 'NOW' },
  });
  await trace.click();
  await expect(page).toHaveURL(new RegExp('/key-cards\\?stay=' + stay.id));
  await expect(page.getByTestId('key-card-list')).toContainText('NO.' + printedNumber);
  await expect(page.getByTestId('key-card-list')).toContainText(east.label);
  await expect(page.getByRole('link', { name: '返回房卡汇总' })).toBeVisible();
});

testWithShots('LED-01 LED-04 360px 登记无房混合用途团队 37 张，部分收回再两步全收', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await reportLogin(page, '合成前台');
  const name = unique('团队领卡'), team = unique('团队部门');
  await ledger(page).getByRole('button', { name: '登记团队', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记团队房卡' });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('卡数').fill('37');
  await form.getByLabel('用途').selectOption('GUEST_AND_LEADER');
  await form.getByLabel('团队或部门').fill(team);
  await expect.poll(() => form.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(page, 'team-registration.png');
  await form.getByRole('button', { name: '保存登记' }).click();
  await expect(form).toBeHidden();
  const [batch] = await batches(page, team);
  expect(batch).toMatchObject({ rooms: [], needsReview: false, headcount: null, cardCount: 37, purpose: 'GUEST_AND_LEADER' });
  await findBatch(page, name);
  const row = batchRow(page, batch!.id);
  const collect = page.getByRole('dialog', { name: '收回房卡' });
  await row.getByRole('button', { name: '收回', exact: true }).click();
  await expect(collect.getByText('必达注销：未确认')).toBeVisible();
  await expect(collect.getByRole('checkbox', { name: '同时办理离店' })).toHaveCount(0);
  await expect(collect.getByRole('checkbox')).not.toBeChecked();
  await collect.getByRole('radio', { name: '部分收回' }).check();
  const count = collect.getByLabel('本次收回张数');
  await count.fill('38');
  await expect(collect.getByRole('button', { name: '确认收回' })).toBeDisabled();
  await count.fill('7');
  await shot(page, 'card-return.png');
  await collect.getByRole('button', { name: '确认收回' }).click();
  await expect(row).toContainText('部分收回');
  await expect(row).toContainText('未收 30 / 共 37 张');
  await row.getByRole('button', { name: '收回', exact: true }).click();
  await collect.getByRole('button', { name: '确认收回' }).click();
  await expect(row).toHaveCount(0);
  await ledger(page).getByRole('button', { name: '筛选', exact: true }).click();
  await ledger(page).getByRole('combobox', { name: '状态', exact: true }).selectOption('returned');
  await expect(row).toContainText('已收齐');
  expect((await batches(page, name))[0]).toMatchObject({ returnedCount: 37, markedDisabledInLock: false, rooms: [] });
  await row.getByRole('button', { name: '补记注销', exact: true }).click();
  const record = page.getByRole('dialog', { name: '补记必达注销' });
  await expect(record.getByRole('button', { name: '确认补记注销' })).toBeDisabled();
  await record.getByRole('checkbox', { name: '已在必达确认本批全部注销' }).check();
  await record.getByRole('button', { name: '确认补记注销' }).click();
  await expect(record).toBeHidden();
  expect((await batches(page, name))[0]).toMatchObject({ returnedCount: 37, markedDisabledInLock: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await ledger(page).getByRole('combobox', { name: '状态', exact: true }).selectOption('in_use');
  await ledger(page).getByRole('button', { name: '到入住历史搜索', exact: true }).click();
  const history = page.getByTestId('stay-history-search');
  const historyInput = history.getByLabel('搜索姓名或楼栋房号');
  const historyRow = history.locator('[data-history-id]').filter({ hasText: name });
  await expect(historyInput).toHaveValue(name);
  await expect(historyRow.getByText('仅领卡', { exact: true })).toBeVisible();
  await expect(historyRow).toContainText(`领卡人 ${name}`);
  await page.reload();
  await expect(historyInput).toHaveValue('');
});

testWithShots('LED-03 360px 首屏完整显示至少六批，整行开详情且筛选默认收起', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await reportLogin(page, '合成前台');
  const marker = unique('紧凑台账');
  const names = Array.from({ length: 8 }, (_, index) => '领卡人' + (index + 1));
  await Promise.all(names.map(recipient => createBatch(page, recipient, { teamName: marker })));
  await page.reload();

  const panel = ledger(page);
  const search = panel.getByLabel('领卡人、团队或楼栋房号');
  const filters = panel.getByRole('button', { name: '筛选', exact: true });
  const status = panel.getByRole('combobox', { name: '状态', exact: true });
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await expect(status).toBeHidden();
  await expect(panel.getByText('更多筛选', { exact: true })).toBeHidden();
  const rows = panel.getByTestId(/^ledger-batch-/);
  await expect.poll(() => rows.evaluateAll(elements => {
    const navigation = document.querySelector('.mobile-tab-bar')?.getBoundingClientRect();
    const bottom = Math.min(window.innerHeight, navigation?.top ?? window.innerHeight);
    return elements.filter(element => {
      const row = element.getBoundingClientRect();
      return row.height > 0 && row.top >= 0 && row.bottom <= bottom && row.left >= 0 && row.right <= window.innerWidth;
    }).length;
  })).toBeGreaterThanOrEqual(6);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await shot(page, 'card-ledger-360.png');

  await search.fill(marker);
  await search.press('Enter');
  await expect(rows).toHaveCount(names.length);
  const first = rows.first();
  await expect(first).toContainText(marker);
  await expect(first).not.toContainText('未登记');
  await expect(first.getByRole('button', { name: '详情', exact: true })).toHaveCount(0);
  await first.click({ position: { x: 12, y: 33 } });
  const detail = page.getByRole('dialog', { name: '批次详情' });
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await first.getByRole('button', { name: /^查看批次详情/ }).press('Enter');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await filters.click();
  await expect(filters).toHaveAttribute('aria-expanded', 'true');
  await expect(status).toHaveValue('in_use');
  await expect(panel.getByText('更多筛选', { exact: true })).toBeVisible();
});

testWithShots('LED-04 HK-01 跨栋同号房分次收卡，按所选房间离店和清扫', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await reportLogin(page);
  const first = await createRoom(page, '离店东楼', '101');
  const second = await createRoom(page, '留住西楼', '101');
  const batch = await createBatch(page, unique('收卡离店'), {
    rooms: [{ roomId: first.roomId }, { roomId: second.roomId }],
  });
  await findBatch(page, batch.recipientName);
  await batchRow(page, batch.id).getByRole('button', { name: '收回', exact: true }).click();
  const form = page.getByRole('dialog', { name: '收回房卡' });
  await form.getByRole('radio', { name: '部分收回' }).check();
  await form.getByLabel('本次收回张数').fill('1');
  await form.getByRole('checkbox', { name: '同时办理离店' }).check();
  await expect(form.getByRole('checkbox', { name: first.label, exact: true })).toBeChecked();
  const other = form.getByRole('checkbox', { name: second.label, exact: true });
  await expect(other).toBeChecked();
  await other.uncheck();
  await shot(page, 'card-return-with-departure.png');
  const returned = page.waitForResponse(response => response.url().endsWith('/' + batch.id + '/returns')
    && response.request().method() === 'POST');
  await form.getByRole('button', { name: '确认收回并离店' }).click();
  const response = await returned;
  const firstLink = batch.rooms.find(room => room.roomId === first.roomId)!;
  expect(response.request().postDataJSON()).toEqual({
    count: 1, expectedReturnedCount: batch.returnedCount, expectedStayVersions: { [firstLink.stayId!]: firstLink.stayVersion },
    confirmDeparture: true, departureLinkIds: [firstLink.linkId],
  });
  expect(CardBatchResponseSchema.parse(await response.json())).toMatchObject({
    batch: { returnedCount: 1 }, departedRooms: [{ linkId: firstLink.linkId, roomId: first.roomId }],
  });
  await expect(form).toBeHidden();
  await expect(ledger(page).getByText('已退房 1 间，已生成清扫任务。', { exact: true })).toBeVisible();
  const receipt = ledger(page).getByTestId('card-ledger-receipt');
  await expect(receipt.getByRole('list', { name: '本次离店房间', exact: true }).getByRole('listitem')).toHaveCount(1);
  await expect(receipt.getByRole('button', { name: '查看清扫 ' + first.label, exact: true })).toBeVisible();
  await expect(receipt).toContainText(first.label);
  await expect(receipt).not.toContainText(second.label);
  await expect(receipt).toContainText('本批已收 1 / 3 张 · 未登记必达注销');
  await receipt.scrollIntoViewIfNeeded();
  await shot(page, 'card-departure-receipt.png');
  const reservation = ReservationResponseSchema.parse(await (await page.request.get('/api/reservations/' + firstLink.reservationId)).json()).reservation;
  expect(reservation.stays.find(stay => stay.roomId === first.roomId)?.status).toBe('CHECKED_OUT');
  expect(reservation.stays.find(stay => stay.roomId === second.roomId)?.status).toBe('IN_HOUSE');
  const tasks = await page.request.get('/api/tasks', { params: { floorId: first.floorId, type: 'CLEANING' } });
  expect(TaskPageSchema.parse(await tasks.json()).tasks).toMatchObject([{ room: { id: first.roomId }, status: 'PENDING' }]);

  const row = batchRow(page, batch.id);
  await expect(row.getByText(first.label + '（已离店）', { exact: true })).toHaveClass(/\bmuted\b/);
  await expect(row.getByText(second.label + '（在住）', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: '详情', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '批次详情' });
  const departedItem = detail.getByRole('listitem').filter({ hasText: first.label });
  await expect(departedItem.getByText('已离店', { exact: true })).toBeVisible();
  await expect(departedItem).toHaveClass(/\bmuted\b/);
  await expect(detail.getByRole('listitem').filter({ hasText: second.label }).getByText('在住', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();

  await row.getByRole('button', { name: '收回', exact: true }).click();
  const collect = page.getByRole('dialog', { name: '收回房卡' });
  await collect.getByRole('checkbox', { name: '同时办理离店' }).check();
  const rooms = collect.getByRole('group', { name: '本次离店房间' });
  const remaining = rooms.getByRole('checkbox', { name: second.label, exact: true });
  await expect(rooms.getByRole('checkbox')).toHaveCount(1);
  await expect(remaining).toBeChecked();
  const confirm = collect.getByRole('button', { name: '确认收回并离店' });
  await remaining.uncheck();
  await expect(confirm).toBeDisabled();
  await expect(collect.getByRole('button', { name: /请至少选择一间离店房间/ })).toBeVisible();
  await remaining.check();
  await shot(page, 'card-return-last-departure-room.png');
  await collect.getByRole('checkbox', { name: '同时办理离店' }).uncheck();
  await collect.getByRole('button', { name: '确认收回', exact: true }).click();
  await expect(collect).toBeHidden();
  await ledger(page).getByRole('combobox', { name: '状态', exact: true }).selectOption('returned');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '离店与注销', exact: true }).click();
  const departDialog = page.getByRole('dialog', { name: '离店与注销' });
  const departCheck = departDialog.getByRole('checkbox', { name: '办理离店', exact: true });
  await expect(departCheck).toBeChecked();
  const lastRoom = departDialog.getByRole('group', { name: '本次离店房间' }).getByRole('checkbox', { name: second.label, exact: true });
  await expect(lastRoom).toBeChecked();
  const confirmDepart = departDialog.getByRole('button', { name: '确认离店', exact: true });
  await expect(confirmDepart).toBeEnabled();
  await lastRoom.uncheck();
  await expect(confirmDepart).toBeDisabled();
  await departDialog.getByRole('button', { name: /请至少选择一间离店房间/ }).click();
  await expect(lastRoom).toBeFocused();
  await departCheck.uncheck();
  await expect(departDialog.getByRole('button', { name: '确认补记注销', exact: true })).toBeDisabled();
  await expect(departDialog.getByRole('button', { name: /请勾选办理离店或已在必达确认注销/ })).toBeVisible();
  await departCheck.check();
  await lastRoom.check();
  await departDialog.getByRole('checkbox', { name: '已在必达确认本批全部注销' }).check();
  const scope = departDialog.getByText('本次确认注销的全部房间');
  await expect(scope).toContainText(first.label);
  await expect(scope).toContainText(second.label);
  await shot(page, 'card-return-lock-scope.png');
  await confirmDepart.click();
  await expect(departDialog).toBeHidden();
  await expect(receipt).toContainText(second.label);
  await expect(receipt).not.toContainText(first.label);
  await expect(receipt).toContainText('本批已收 3 / 3 张 · 已登记必达注销');
  const [updated] = await batches(page, batch.recipientName);
  expect(updated).toMatchObject({ returnedCount: batch.cardCount, markedDisabledInLock: true, rooms: expect.arrayContaining([
    expect.objectContaining({ roomId: first.roomId, departed: true }),
    expect.objectContaining({ roomId: second.roomId, departed: true }),
  ]) });
});

testWithShots('LED-02 房间冲突可只登记待核对，随后补加、移除误录房间', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page);
  const occupied = await createRoom(page, '已住房楼', '101');
  const extra = await createRoom(page, '待加房楼', '102');
  const occupiedBatch = await createBatch(page, unique('原入住'), {
    rooms: [{ roomId: occupied.roomId }],
  });
  const original = CardBatchResponseSchema.parse(await reportWrite(page, ledgerPath + '/' + occupiedBatch.id + '/returns',
    { count: 0, expectedReturnedCount: occupiedBatch.returnedCount, markedDisabledInLock: true,
      expectedRoomLinkIds: occupiedBatch.rooms.map(room => room.linkId) })).batch;
  const name = unique('冲突领卡');
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡' });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('房号', { exact: true }).fill(occupied.label);
  await form.getByRole('button', { name: '保存登记' }).click();
  const outcome = form.locator('.outcome-notice');
  await expect(outcome).toContainText(/已有住宿安排|冲突/);
  await expect(outcome.locator('.conflict-list')).toContainText(occupied.label);
  await expect(form.getByRole('button', { name: '只登记不占房' })).toBeVisible();
  await outcome.scrollIntoViewIfNeeded();
  await shot(page, 'room-conflict.png');
  expect(await batches(page, name)).toEqual([]);
  await form.getByRole('button', { name: '只登记不占房' }).click();
  await expect(form).toBeHidden();
  const receipt = ledger(page).getByTestId('card-ledger-receipt');
  const unoccupied = receipt.getByRole('list', { name: '仅登记未占房的房间', exact: true });
  await expect(receipt).toContainText('以下房间只登记领卡，未占房。');
  await expect(unoccupied.getByRole('listitem')).toHaveText([occupied.label]);
  await receipt.scrollIntoViewIfNeeded();
  await shot(page, 'card-register-only-receipt.png');
  const [batch] = await batches(page, name);
  expect(batch).toMatchObject({ needsReview: true, rooms: [{ roomId: occupied.roomId, stayId: null }] });
  expect((await batches(page, original.recipientName))[0]).toEqual(original);
  await findBatch(page, name);
  const row = batchRow(page, batch!.id);
  await expect(row).toContainText('待核对');
  await row.getByRole('button', { name: '详情' }).click();
  const detail = page.getByRole('dialog', { name: '批次详情' });
  await detail.getByRole('button', { name: '添加房间' }).click();
  await detail.getByLabel('房号', { exact: true }).fill(extra.label);
  await detail.getByRole('button', { name: '保存房间' }).click();
  const added = detail.getByRole('listitem').filter({ hasText: extra.label });
  await expect(added.getByRole('link', { name: '住宿段' })).toBeVisible();
  await added.getByRole('button', { name: '移除', exact: true }).click();
  await detail.getByLabel('移除原因').fill('合成误录，房间未使用');
  await expect(detail.getByRole('button', { name: '确认移除' })).toBeDisabled();
  await detail.getByRole('checkbox', { name: '这间房的卡已收回或已在必达按房退房' }).check();
  await detail.getByRole('button', { name: '确认移除' }).click();
  await expect(added).toHaveCount(0);
  expect((await batches(page, name))[0]).toMatchObject({ rooms: [{ roomId: occupied.roomId, stayId: null }] });

  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  const expiredName = unique('过期补记');
  const beijingNow = Date.now() + 8 * 3_600_000;
  const expiredOn = new Date(beijingNow - 86_400_000).toISOString().slice(0, 10);
  const actualTime = new Date(beijingNow - 2 * 86_400_000).toISOString().slice(0, 16);
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  await form.getByLabel('领卡人').fill(expiredName);
  await form.getByLabel('到期日', { exact: true }).fill(expiredOn);
  await form.getByLabel('房号', { exact: true }).fill(occupied.label + '，' + extra.label);
  await form.getByRole('checkbox', { name: '不是现在发生的？', exact: true }).check();
  await form.getByLabel('实际制卡时间（北京时间）', { exact: true }).fill(actualTime);
  await form.getByRole('button', { name: '保存登记' }).click();
  await expect(form).toBeHidden();
  await expect(receipt).toContainText('以下房间只登记领卡，未占房。');
  await expect(unoccupied.getByRole('listitem')).toHaveCount(2);
  await expect(unoccupied).toContainText(occupied.label);
  await expect(unoccupied).toContainText(extra.label);
  const [expiredBatch] = await batches(page, expiredName);
  expect(expiredBatch).toMatchObject({ needsReview: true, rooms: expect.arrayContaining([
    expect.objectContaining({ roomId: occupied.roomId, stayId: null }),
    expect.objectContaining({ roomId: extra.roomId, stayId: null }),
  ]) });
  await receipt.scrollIntoViewIfNeeded();
  await shot(page, 'card-expired-registration-receipt.png');
});

test('KEY-10 设备楼登记和加房须明确确认人工补登', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page);
  const first = await createRoom(page, '设备登记楼', '101', 'DEVICE');
  const second = await createRoom(page, '设备加房楼', '102', 'DEVICE');
  const name = unique('设备离线领卡');
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡' });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('房号', { exact: true }).fill(first.label);
  const save = form.getByRole('button', { name: '保存登记' });
  await save.click();
  const offline = form.getByRole('checkbox', { name: '设备离线，人工补登' });
  await expect(offline).not.toBeChecked();
  await expect(form.getByText(/设备模式楼栋请走设备制卡。设备离线/)).toBeVisible();
  await expect(save).toBeDisabled();
  await offline.check();
  await save.click();
  await expect(form).toBeHidden();
  const [batch] = await batches(page, name);
  expect(batch).toMatchObject({ manualFallback: true, rooms: [{ roomId: first.roomId, stayId: expect.any(String) }] });
  await findBatch(page, name);
  await batchRow(page, batch!.id).getByRole('button', { name: '详情' }).click();
  const detail = page.getByRole('dialog', { name: '批次详情' });
  await detail.getByRole('button', { name: '添加房间' }).click();
  await detail.getByLabel('房号', { exact: true }).fill(second.label);
  const add = detail.getByRole('button', { name: '保存房间' });
  await add.click();
  const addOffline = detail.getByRole('checkbox', { name: '设备离线，人工补登' });
  await expect(addOffline).not.toBeChecked();
  await expect(add).toBeDisabled();
  await addOffline.check();
  await add.click();
  await expect(detail.getByRole('listitem').filter({ hasText: second.label })).toContainText('住宿段');
});

test('LED-02 KEY-09 设备拦截占房后可改为只登记不占房', async ({ page }) => {
  await reportLogin(page);
  const room = await createRoom(page, '注销待核对楼', '101');
  const name = unique('仅登记领卡');
  await page.route('**/api/card-batches', route => route.fulfill({
    status: 409, json: createApiError('ROOM_DEVICE_EXECUTION_BLOCKED', 'synthetic-checkout-blocked'),
  }), { times: 1 });
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡' });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('房号', { exact: true }).fill(room.label);
  await form.getByRole('button', { name: '保存登记' }).click();
  await form.getByRole('button', { name: '只登记不占房' }).click();
  await expect(form).toBeHidden();
  const [batch] = await batches(page, name);
  expect(batch).toMatchObject({ needsReview: true, rooms: [{ roomId: room.roomId, stayId: null }] });
});

test('LED-02 登记保存后显著提示正在注销的房号和重新制卡步骤', async ({ page }) => {
  await reportLogin(page);
  const room = await createRoom(page, '注销提示楼', '101');
  await page.route('**/api/card-batches', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), checkoutWarning: {
      roomIds: [room.roomId], message: '该房正在执行注销，刚做的卡可能已失效，请等注销完成后在必达重新制卡',
    } } });
  });
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡' });
  await form.getByLabel('领卡人').fill(unique('注销提示'));
  await form.getByLabel('房号', { exact: true }).fill(room.label);
  await form.getByRole('button', { name: '保存登记' }).click();
  await expect(form).toBeHidden();
  const warning = ledger(page).getByRole('alert').filter({ hasText: room.label });
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('该房正在执行注销，刚做的卡可能已失效，请等注销完成后在必达重新制卡');
});

test('KEY-09 台账登记和加房展示旧批次风险，用同一幂等键确认', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page);
  const first = await createRoom(page, '旧卡风险楼', '101');
  const second = await createRoom(page, '加房旧卡风险楼', '102');
  const old = await createBatch(page, unique('旧卡未收'), { rooms: [{ roomId: first.roomId }], registerOnly: true });
  await createBatch(page, unique('旧卡未收'), { rooms: [{ roomId: second.roomId }], registerOnly: true });
  const attempts: { key: string | undefined; body: Record<string, unknown> }[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if ((path === '/api/card-batches' && request.method() === 'POST') ||
      (path.startsWith('/api/card-batches/') && request.method() === 'PATCH')) {
      attempts.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() as Record<string, unknown> });
    }
  });
  const name = unique('核对后领卡');
  await ledger(page).getByRole('button', { name: '登记房卡', exact: true }).click();
  const form = page.getByRole('dialog', { name: '登记房卡' });
  await form.getByLabel('领卡人').fill(name);
  await form.getByLabel('房号', { exact: true }).fill(first.label);
  await form.getByRole('button', { name: '保存登记' }).click();
  const panel = page.getByTestId('card-risk-confirmation');
  await expect(panel).toContainText(old.recipientName);
  await expect(panel).toContainText('旧批次未收 3 张');
  const confirm = panel.getByRole('button', { name: '确认风险并继续登记房卡' });
  await expect(confirm).toBeDisabled();
  await panel.getByRole('checkbox', { name: /已逐项核对/ }).check();
  await confirm.click();
  await expect(form).toBeHidden();
  const [batch] = await batches(page, name);
  await findBatch(page, name);
  await batchRow(page, batch!.id).getByRole('button', { name: '详情' }).click();
  const detail = page.getByRole('dialog', { name: '批次详情' });
  await detail.getByRole('button', { name: '添加房间' }).click();
  await detail.getByLabel('房号', { exact: true }).fill(second.label);
  await detail.getByRole('button', { name: '保存房间' }).click();
  await expect(panel).toContainText('旧批次未收 3 张');
  await panel.getByRole('checkbox', { name: /已逐项核对/ }).check();
  await panel.getByRole('button', { name: '确认风险并继续加房' }).click();
  await expect(detail.getByRole('listitem').filter({ hasText: second.label })).toContainText('住宿段');
  expect(attempts).toHaveLength(4);
  for (const index of [0, 2]) {
    const original = attempts[index]!, confirmed = attempts[index + 1]!;
    expect(original.key).toEqual(expect.any(String));
    expect(confirmed.key).toBe(original.key);
    expect(confirmed.body).toEqual({ ...original.body, confirmCardRisk: { snapshot: expect.any(String), confirmed: true } });
  }
});

test('LED-03 默认在用含逾期，按用途和到期日服务端筛选', async ({ page }) => {
  await reportLogin(page);
  const marker = unique('逾期筛选'), expired = '2020-02-29';
  const overdue = await createBatch(page, marker + '旧', { expiresOn: expired });
  await createBatch(page, marker + '新', { purpose: 'GUEST' });
  await findBatch(page, overdue.recipientName);
  await expect(ledger(page).getByRole('combobox', { name: '状态', exact: true })).toHaveValue('in_use');
  await expect(batchRow(page, overdue.id)).toContainText('逾期未收');
  await ledger(page).getByLabel('领卡人、团队或楼栋房号').fill(marker);
  await ledger(page).getByText('更多筛选', { exact: true }).click();
  await ledger(page).getByRole('combobox', { name: '用途', exact: true }).selectOption('VISITOR');
  await ledger(page).getByLabel('到期日起').fill(expired);
  await ledger(page).getByLabel('到期日止').fill(expired);
  await ledger(page).getByRole('button', { name: '筛选', exact: true }).click();
  await expect(batchRow(page, overdue.id)).toBeVisible();
  await expect(ledger(page).getByText(marker + '新', { exact: true })).toHaveCount(0);
  const status = ledger(page).getByRole('combobox', { name: '状态', exact: true });
  await status.selectOption('overdue');
  await expect(batchRow(page, overdue.id)).toBeVisible();
  await ledger(page).getByLabel('到期日起').fill('2020-03-01');
  await status.selectOption('all');
  await expect(ledger(page).getByRole('alert')).toContainText('请核对到期日期范围。');
  await expect(status).toHaveValue('overdue');
});

test('LED-07 隐藏行可手动导入，历史批次标明来源并锁定房间关联', async ({ page }) => {
  const ExcelJS = createRequire(new URL('../../api/package.json', import.meta.url))('exceljs') as {
    Workbook: new () => {
      addWorksheet(name: string): {
        addRow(values: unknown[]): { hidden: boolean; getCell(index: number): { font: { strike: boolean } } };
      };
      xlsx: { writeBuffer(): Promise<Uint8Array> };
    };
  };
  await reportLogin(page);
  const number = unique('导入房号');
  const room = await createRoom(page, '导入测试楼', number);
  const visible = unique('可见领卡人');
  const hidden = unique('隐藏领卡人');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('房卡汇总');
  sheet.addRow(['房卡汇总']);
  sheet.addRow(['序号', '卡号', '人数/房卡数', '制卡时间', '注册/注销', '做卡人', '时效', '功能', '使用部门/使用人', '领卡人', '卡状态', '备注']);
  sheet.addRow([1, null, 2, '2026年10月1日', '', '', '2026年10月2日', '访客', '', visible, '', number]);
  const hiddenRow = sheet.addRow([2, null, 1, '2026年10月1日', '', '', '2026年10月2日', '访客', '', hidden, '', number]);
  hiddenRow.hidden = true;
  hiddenRow.getCell(12).font = { strike: true };

  await page.goto('/card-ledger/import');
  await page.getByLabel('Excel 文件').setInputFiles({
    name: '合成房卡.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  });
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.getByText('隐藏行', { exact: true })).toBeVisible();
  await expect(page.getByLabel('导入第 3 行', { exact: true })).toBeChecked();
  const includeHidden = page.getByLabel('导入第 4 行', { exact: true });
  await expect(includeHidden).not.toBeChecked();
  await expect(page.getByRole('button', { name: '确认导入 1 行' })).toBeEnabled();
  await includeHidden.check();
  await expect(page.getByRole('row').filter({ hasText: hidden })).toContainText('已撤');
  await expect(page.getByLabel(/^第 4 行关联/)).toHaveCount(0);
  await page.getByLabel(/^第 3 行关联/).check();
  await page.getByRole('button', { name: '确认导入 2 行' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已导入 2 行' })).toBeVisible();

  const [batch] = await batches(page, visible, 'in_use');
  expect(batch).toMatchObject({ rooms: [{ roomId: room.roomId }], source: 'IMPORT' });
  expect((await batches(page, hidden, 'in_use'))[0]).toMatchObject({ rooms: [], source: 'IMPORT' });
  await page.goto('/');
  await findBatch(page, visible);
  const row = batchRow(page, batch!.id);
  await expect(row.getByText('导入', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: '详情' }).click();
  const detail = page.getByRole('dialog', { name: '批次详情' });
  await expect(detail.getByText('导入', { exact: true })).toBeVisible();
  await expect(detail.getByText('历史记录，房间关联在导入时确定')).toBeVisible();
  await expect(detail.getByText(room.label, { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '添加房间' })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: '移除', exact: true })).toHaveCount(0);
});

testWithShots('LED-04 另一桌先收回时刷新未收数量，先加房时重新确认注销，未交卡可单独离店', async ({ page, browser }) => {
  test.setTimeout(60_000);
  await reportLogin(page, '合成前台');
  const batch = await createBatch(page, unique('并发收卡'));
  await findBatch(page, batch.recipientName);
  await batchRow(page, batch.id).getByRole('button', { name: '收回', exact: true }).click();
  const collect = page.getByRole('dialog', { name: '收回房卡' });
  const reselect = collect.getByRole('button', { name: '确认办理', exact: true });
  const lockOnly = collect.getByRole('radio', { name: '仅补记必达注销' });
  const lock = collect.getByRole('checkbox', { name: '已在必达确认本批全部注销' });
  const mark = collect.getByRole('button', { name: '确认补记注销' });
  const depart = collect.getByRole('checkbox', { name: '同时办理离店' });
  await expect(collect.getByRole('radio', { name: '收回全部 3 张' })).toBeChecked();
  await collect.getByRole('radio', { name: '部分收回', exact: true }).check();
  await collect.getByLabel('本次收回张数').fill('2');
  const endpoint = '/api' + ledgerPath + '/' + batch.id + '/returns';
  await page.route('**' + endpoint, async route => {
    await reportWrite(page, endpoint.slice(4), { count: 2, expectedReturnedCount: batch.returnedCount });
    await route.continue();
  }, { times: 1 });
  await collect.getByRole('button', { name: '确认收回' }).click();
  await expect(collect.getByRole('alert')).toContainText('情况已变化，请刷新后重新确认');
  await expect(collect).toContainText('未收 1 张');
  expect((await batches(page, batch.recipientName))[0]?.returnedCount).toBe(2);
  await expect(collect.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(reselect).toBeDisabled();
  await collect.getByRole('radio', { name: '收回全部 1 张' }).check();
  await collect.getByRole('button', { name: '确认收回' }).click();
  await expect(collect).toBeHidden();
  expect((await batches(page, batch.recipientName))[0]?.returnedCount).toBe(3);

  const other = await browser.newPage({ baseURL: new URL(page.url()).origin });
  await reportLogin(other);
  await test.step('到期批次仅补记注销遇到数量变动后重新选择', async () => {
    const room = await createRoom(other, '收卡并发住房', '103');
    const current = await createBatch(page, unique('并发零张注销'), {
      expiresOn: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), rooms: [{ roomId: room.roomId }],
    });
    await findBatch(page, current.recipientName);
    await batchRow(page, current.id).getByRole('button', { name: '收回', exact: true }).click();
    await expect(depart).toBeChecked();
    await lockOnly.check();
    await expect(depart).not.toBeChecked();
    await lock.check();
    const returnPath = ledgerPath + '/' + current.id + '/returns';
    const waitForReturn = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api' + returnPath
      && response.request().method() === 'POST');
    const lockInput = { count: 0, markedDisabledInLock: true, expectedRoomLinkIds: current.rooms.map(link => link.linkId) };
    await reportWrite(other, returnPath, { count: 1, expectedReturnedCount: 0 });

    const rejected = waitForReturn();
    await mark.click();
    const conflict = await rejected;
    expect(conflict.status()).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'LEDGER_RETURN_STALE' });
    expect(conflict.request().postDataJSON()).toEqual({ ...lockInput, expectedReturnedCount: 0 });
    await expect(collect.getByRole('alert')).toContainText('情况已变化，请刷新后重新确认');
    await expect(collect).toContainText('未收 2 张（已收 1 / 3）');
    await expect(collect.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(collect.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(reselect).toBeDisabled();
    await shot(page, 'card-return-count-changed.png');

    await collect.getByRole('radio', { name: '收回全部 2 张' }).check();
    await expect(depart).not.toBeChecked();
    await lockOnly.check();
    await expect(mark).toBeDisabled();
    await expect(depart).not.toBeChecked();
    await lock.check();
    const saved = waitForReturn();
    await mark.click();
    const response = await saved;
    expect(response.request().postDataJSON()).toEqual({ ...lockInput, expectedReturnedCount: 1 });
    expect(CardBatchResponseSchema.parse(await response.json()).batch).toMatchObject({
      returnedCount: 1, markedDisabledInLock: true, rooms: [{ roomId: room.roomId, canDepart: true, departed: false }],
    });
    await expect(collect).toBeHidden();
  });
  const first = await createRoom(other, '原住房', '101');
  const second = await createRoom(other, '新加房', '102');
  const current = await createBatch(page, unique('加房后注销'), {
    expiresOn: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), rooms: [{ roomId: first.roomId }],
  });
  await findBatch(page, current.recipientName);
  const open = batchRow(page, current.id).getByRole('button', { name: '收回', exact: true });
  await open.click();
  await lockOnly.check();
  await lock.check();

  await findBatch(other, current.recipientName);
  await batchRow(other, current.id).getByRole('button', { name: '详情', exact: true }).click();
  const detail = other.getByRole('dialog', { name: '批次详情' });
  await detail.getByRole('button', { name: '添加房间' }).click();
  await detail.getByLabel('房号', { exact: true }).fill(second.label);
  await detail.getByRole('button', { name: '保存房间' }).click();
  await expect(detail.getByRole('listitem').filter({ hasText: second.label })).toContainText('住宿段');
  await other.close();

  await mark.click();
  await expect(collect.getByRole('alert')).toContainText('本批房间已变化');
  await expect(collect.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(collect.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(reselect).toBeDisabled();
  await shot(page, 'card-return-rooms-changed.png');
  await collect.getByRole('radio', { name: '收回全部 3 张' }).check();
  await expect(depart).not.toBeChecked();
  await depart.check();
  await expect(collect.getByRole('group', { name: '本次离店房间' }).getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(collect.getByRole('button', { name: '确认收回并离店' })).toBeDisabled();
  await lockOnly.check();
  await expect(mark).toBeDisabled();
  await lock.check();
  const scope = collect.getByText('本次确认注销的全部房间');
  await expect(scope).toContainText(first.label);
  await expect(scope).toContainText(second.label);
  await mark.click();
  await expect(collect).toBeHidden();
  const [marked] = await batches(page, current.recipientName);
  expect(marked).toMatchObject({ returnedCount: 0, markedDisabledInLock: true, rooms: [{ canDepart: true }, { canDepart: true }] });

  await open.click();
  await collect.getByRole('radio', { name: '本次不收卡' }).check();
  await expect(lock).toHaveCount(0);
  const confirm = collect.getByRole('button', { name: '确认离店', exact: true });
  await expect(confirm).toBeDisabled();
  await collect.getByRole('checkbox', { name: '办理离店', exact: true }).check();
  await collect.getByRole('checkbox', { name: second.label, exact: true }).uncheck();
  await shot(page, 'card-return-departure-only.png');
  const returned = page.waitForResponse(response => response.url().endsWith('/' + current.id + '/returns')
    && response.request().method() === 'POST');
  await confirm.click();
  const response = await returned;
  const link = marked!.rooms.find(room => room.roomId === first.roomId)!;
  expect(response.request().postDataJSON()).toEqual({
    count: 0, expectedReturnedCount: 0, confirmDeparture: true, departureLinkIds: [link.linkId],
    expectedStayVersions: { [link.stayId!]: link.stayVersion },
  });
  expect(CardBatchResponseSchema.parse(await response.json()).departedRooms).toMatchObject([{ roomId: first.roomId }]);
  await expect(collect).toBeHidden();
  expect((await batches(page, current.recipientName))[0]).toMatchObject({
    cardCount: 3, returnedCount: 0, markedDisabledInLock: true, rooms: expect.arrayContaining([
      expect.objectContaining({ roomId: first.roomId, departed: true }),
      expect.objectContaining({ roomId: second.roomId, canDepart: true }),
    ]),
  });
});

test('LED-03 服务器分页保留筛选并可回到原页', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page, '合成前台');
  const team = unique('台账分页');
  const names = Array.from({ length: 21 }, (_, index) => team + '-' + index);
  for (let index = 0; index < names.length; index += 5) {
    await Promise.all(names.slice(index, index + 5).map(name => createBatch(page, name, { teamName: team })));
  }
  await page.goto('/');
  const search = ledger(page).getByLabel('领卡人、团队或楼栋房号');
  const next = ledger(page).getByRole('button', { name: '下一页', exact: true });
  await search.fill(team);
  await ledger(page).getByRole('button', { name: '筛选', exact: true }).click();
  const visible = ledger(page).getByTestId(/^ledger-batch-/);
  await expect(ledger(page).getByText('第 1 / 2 页 · 共 21 批')).toBeVisible();
  await expect(visible).toHaveCount(20);
  const ids = () => visible.evaluateAll(rows => rows.map(row => row.getAttribute('data-testid')));
  const first = await ids();
  await next.click();
  await expect(ledger(page).getByText('第 2 / 2 页 · 共 21 批')).toBeVisible();
  await expect(visible).toHaveCount(1);
  expect(first).not.toContain((await ids())[0]);
  await ledger(page).getByRole('button', { name: '上一页', exact: true }).click();
  await expect(ledger(page).getByText('第 1 / 2 页 · 共 21 批')).toBeVisible();
  await expect.poll(ids).toEqual(first);

  await next.click();
  await expect(ledger(page).getByText('第 2 / 2 页 · 共 21 批')).toBeVisible();
  const name = names[0]!;
  await search.fill(name);
  const filtered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/card-batches/search');
  await ledger(page).getByRole('combobox', { name: '状态', exact: true }).selectOption('all');
  const response = await filtered;
  expect(new URL(response.url()).search).toBe('');
  expect(response.request().method()).toBe('POST');
  expect(response.request().postDataJSON()).toMatchObject({ q: name, status: 'all', page: 1 });
  expect(CardBatchListSchema.parse(await response.json())).toMatchObject({ page: 1, total: 1 });
  await expect(visible).toHaveCount(1);
  await expect(visible.first()).toContainText(name);
});

test('INV-G 收回结果未知时重开查原回执，连点只提交一次', async ({ page }) => {
  await reportLogin(page, '合成前台');
  const batch = await createBatch(page, unique('未知收卡'));
  await findBatch(page, batch.recipientName);
  const row = batchRow(page, batch.id);
  await row.getByRole('button', { name: '收回', exact: true }).click();
  const collect = page.getByRole('dialog', { name: '收回房卡' });
  await collect.getByRole('radio', { name: '部分收回' }).check();
  await collect.getByLabel('本次收回张数').fill('1');
  const keys: (string | undefined)[] = [];
  await page.route('**/api/card-batches/' + batch.id + '/returns', async route => {
    keys.push(route.request().headers()['idempotency-key']);
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    if (keys.length === 1) await route.abort();
    else await route.fulfill({ response });
  });
  const confirm = collect.getByRole('button', { name: '确认收回' });
  await confirm.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(collect.getByRole('alert')).toContainText('结果待核对');
  await expect(confirm).toBeDisabled();
  expect(keys).toHaveLength(1);
  const receipt = page.waitForResponse(response => response.url().endsWith('/api/reservation-operations/' + keys[0]));
  await page.reload();
  expect((await receipt).ok()).toBe(true);
  await expect(collect).toBeHidden();
  await expect(ledger(page).getByText('已保存批次 · ' + batch.recipientName)).toBeVisible();
  expect(keys).toEqual([expect.any(String)]);
  expect((await batches(page, batch.recipientName))[0]?.returnedCount).toBe(1);
});

test('IAM-04 写请求被拒后重新核验岗位并隐藏台账', async ({ page }) => {
  await reportLogin(page, '合成前台');
  const batch = await createBatch(page, unique('撤权收卡'));
  await findBatch(page, batch.recipientName);
  await batchRow(page, batch.id).getByRole('button', { name: '收回', exact: true }).click();
  await page.route('**/api/session', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), roles: [], capabilities: [] } });
  });
  await page.route('**/api/card-batches/' + batch.id + '/returns', route => route.fulfill({
    status: 403, json: { code: 'FORBIDDEN', message: '合成岗位撤销', requestId: 'synthetic-ledger-permission' },
  }));
  await page.getByRole('button', { name: '确认收回' }).click();
  await expect(page.getByRole('heading', { name: '岗位待确认' })).toBeVisible();
  await expect(ledger(page)).toHaveCount(0);
  await expect(page.getByTestId('stay-history-search')).toHaveCount(0);
  expect((await batches(page, batch.recipientName))[0]?.returnedCount).toBe(0);
});
