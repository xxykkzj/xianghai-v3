import { expectSignedIn, logout } from './helpers/session.js';
import { expect, test, type Page } from '@playwright/test';
import { shortReference } from '../src/reservations/short-reference.js';

async function login(page: Page, name = '合成前台') {
  await page.goto('/login');
  await page.getByLabel('合成身份').selectOption({ label: name });
  await page.getByRole('button', { name: '使用合成身份进入' }).click();
  await expectSignedIn(page);
}
async function newDraft(page: Page, names: string[], from = '2027-03-01', to = '2027-03-03') {
  await page.goto('/reservations');
  await page.getByRole('button', { name: '新建预订', exact: true }).click();
  await page.getByLabel('联系人', { exact: true }).fill('合成联系人');
  await page.getByLabel('计划到达').fill(from);
  await page.getByLabel('计划离开').fill(to);
  await page.getByLabel('批量名单').fill(names.map((name) => `${name}\t男`).join('\n'));
  await page.getByRole('button', { name: '加入名单', exact: true }).click();
}
async function create(page: Page) {
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
  await page.getByRole('button', { name: '建立待分房订单', exact: true }).click();
  await expect(page.getByRole('heading', { name: '预订详情', exact: true })).toBeVisible();
}
test.describe.configure({ mode: 'serial' });

test('RES-01 RES-07：500 人名单保存、刷新恢复，证件原文不进入浏览器存储', async ({ page }) => {
  await login(page);
  await newDraft(page, Array.from({ length: 500 }, (_, i) => `合成访客${i + 1}`));
  await expect(page.getByTestId('draft-member-count')).toHaveText('名单 500 人');
  await page.getByLabel('第 1 位证件处理').selectOption('SET');
  await page.getByLabel('第 1 位证件类型').selectOption('PASSPORT');
  await page.getByLabel('第 1 位证件号码').fill('SYNTH50001');
  await page.route('**/api/reservation-drafts/*', async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    await route.fetch(); await route.abort('connectionfailed');
  }, { times: 1 });
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toMatch(/SYNTH50001|合成访客|合成联系人/);
  await page.unroute('**/api/reservation-drafts/*');
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByTestId('draft-member-count')).toHaveText('名单 500 人');
  await page.getByRole('button', { name: '用原请求核对' }).click();
  await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
  await expect(page.getByLabel('第 1 位证件号码')).toHaveCount(0);
  await expect(page.getByTestId('member-1')).toContainText('已保护');
  await expect(page.getByLabel('第 1 位姓名')).toHaveValue('合成访客1');
});

test('RES-06：建单响应丢失，刷新后按原操作核对只建立一单', async ({ page }) => {
  await login(page); await newDraft(page, ['合成断网访客']);
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
  const { ReservationResponseSchema } = await import('@hms/contracts');
  let originalReservationId: string | undefined;
  await page.route('**/api/reservations', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    const response = await route.fetch();
    originalReservationId = ReservationResponseSchema.parse(await response.json()).reservation.id;
    await route.abort('connectionfailed');
  });
  await page.getByRole('button', { name: '建立待分房订单', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  await page.unroute('**/api/reservations'); await page.reload();
  await page.getByRole('button', { name: '用原请求核对' }).click();
  await expect(page.getByRole('heading', { name: '预订详情', exact: true })).toBeVisible();
  await expect(page.getByTestId('reservation-members')).toContainText('合成断网访客');
  expect(originalReservationId).toBeDefined();
  await expect(page).toHaveURL(new RegExp(`/reservations/${originalReservationId}$`));
});

test('ALLOC-01 ALLOC-04 ALLOC-05：快捷方案仅预览，逐人调整和部分分房保持人数', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await login(page); await newDraft(page, ['合成甲', '合成乙', '合成丙'], '2027-04-01', '2027-04-03'); await create(page);
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 3 人');
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await page.getByRole('button', { name: '每 N 人一间', exact: true }).click();
  await expect(page.getByTestId('allocation-row')).toHaveCount(2);
  await page.getByRole('button', { name: '全部住一间', exact: true }).click();
  await expect(page.getByTestId('allocation-row')).toHaveCount(1);
  await page.getByRole('button', { name: '每人一间', exact: true }).click();
  await expect(page.getByTestId('allocation-row')).toHaveCount(3);
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 3 人');
  await page.getByLabel('合成丙安排到').selectOption('');
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await expect(page.getByTestId('allocation-preview')).toContainText('可以确认');
  await page.getByRole('button', { name: '确认分房', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 1 人');
  await expect(page.getByTestId('reservation-members')).toContainText('合成丙');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('ALLOC-04：实际拖拽逐人换行与撤回仅修改方案，确认后持久保存', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await login(page, '合成管理员');
  const fixture = await inventoryFixture(page, `${test.info().project.name}-拖拽`);
  const roomA = fixture.rooms.find((room) => room.number === '双甲')!;
  const roomB = fixture.rooms.find((room) => room.number === '双乙')!;
  await logout(page); await login(page);
  const names = ['合成拖动甲', '合成拖动乙', '合成拖动丙'];
  await newDraft(page, names, '2028-10-01', '2028-10-03'); await create(page);
  const { ReservationResponseSchema } = await import('@hms/contracts');
  const reservationId = page.url().split('/').at(-1)!;
  const read = async () => ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${reservationId}`)).json()).reservation;
  const before = await read();
  expect(before.stays).toHaveLength(0);
  expect(before.unassignedMemberIds).toHaveLength(3);
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await manualRows(page, [{ roomId: roomA.id, members: [names[0]!] }, { roomId: roomB.id, members: [names[1]!] }]);
  const rows = page.getByTestId('allocation-row');
  const firstRoomHeading = rows.nth(0).getByRole('heading');
  const secondRoomHeading = rows.nth(1).getByRole('heading');
  const secondRoom = page.getByLabel('第 2 间房间', { exact: true });
  const assignment = (name: string) => page.getByLabel(`${name}安排到`, { exact: true });
  const member = (name: string) => page.locator('.allocation-member').filter({ has: assignment(name) });
  const secondRowId = await assignment(names[1]!).inputValue();
  expect(secondRowId).not.toBe('');
  const roster = page.locator('.allocation-roster');
  // 默认一步移动可能只触发 dragenter，分步拖动让目标行在松手前收到 dragover。
  const dragOptions = { sourcePosition: { x: 6, y: 6 }, steps: 24, scroll: 'none' } as const;
  await roster.scrollIntoViewIfNeeded();
  await member(names[1]!).dragTo(firstRoomHeading, dragOptions);
  await expect(firstRoomHeading).toHaveText('第 1 间 · 2 人');
  await expect(secondRoomHeading).toHaveText('第 2 间 · 0 人');
  await expect(secondRoom).toHaveValue(roomB.id);
  await expect(assignment(names[2]!).getByRole('option', { name: /^第 2 间/ })).toHaveAttribute('value', secondRowId);
  await member(names[2]!).dragTo(secondRoomHeading, dragOptions);
  await expect(secondRoomHeading).toHaveText('第 2 间 · 1 人');
  await expect(assignment(names[2]!)).toHaveValue(secondRowId);
  await expect(secondRoom).toHaveValue(roomB.id);
  await expect(rows.nth(1)).toContainText(names[2]!);
  await member(names[0]!).dragTo(roster.getByRole('heading'), dragOptions);
  await expect(assignment(names[0]!)).toHaveValue('');
  await expect(firstRoomHeading).toHaveText('第 1 间 · 1 人');
  await member(names[0]!).dragTo(secondRoomHeading, dragOptions);
  await expect(secondRoomHeading).toHaveText('第 2 间 · 2 人');
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 3 人');
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await expect(page.getByTestId('allocation-preview')).toContainText('可以确认');
  const previewOnly = await read();
  expect(previewOnly.version).toBe(before.version);
  expect(previewOnly.stays).toEqual(before.stays);
  expect(previewOnly.unassignedMemberIds).toEqual(before.unassignedMemberIds);
  await page.getByRole('button', { name: '确认分房', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  await page.reload();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  const saved = await read();
  const memberId = (name: string) => before.members.find((person) => person.name === name)!.id;
  const active = saved.stays.filter((stay) => stay.status === 'RESERVED');
  expect(saved.version).toBe(before.version + 1);
  expect(active).toHaveLength(2);
  expect(active.find((stay) => stay.roomId === roomA.id)?.memberIds).toEqual([memberId(names[1]!)]);
  expect(active.find((stay) => stay.roomId === roomB.id)?.memberIds.toSorted()).toEqual([memberId(names[0]!), memberId(names[2]!)].toSorted());
  expect(active.flatMap((stay) => stay.memberIds).toSorted()).toEqual(before.members.map((person) => person.id).toSorted());
  expect(saved.unassignedMemberIds).toEqual([]);
});

test('RES-04 RES-05：取消释放未来房间，恢复前重新核查库存', async ({ page }) => {
  await login(page, '合成管理员');
  const fixture = await inventoryFixture(page, `${test.info().project.name}-取消恢复`);
  const ownRoom = fixture.rooms[0]!;
  await logout(page); await login(page);
  const { ReservationResponseSchema, RoomResponseSchema } = await import('@hms/contracts');
  const roomState = async () => RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${ownRoom.id}?date=2027-05-01`)).json()).room.state;
  expect(await roomState()).toMatchObject({ baseState: 'AVAILABLE', heldBeds: 0, occupiedBeds: 0 });
  await newDraft(page, ['合成取消访客'], '2027-05-01', '2027-05-03'); await create(page);
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await manualRows(page, [{ roomId: ownRoom.id, members: ['合成取消访客'] }]);
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await page.getByRole('button', { name: '确认分房', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  const before = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${page.url().split('/').at(-1)}`)).json()).reservation;
  const originalStay = before.stays.find((stay) => stay.status === 'RESERVED');
  expect(originalStay?.roomId).toBe(ownRoom.id);
  expect(await roomState()).toMatchObject({ baseState: 'HELD', heldBeds: ownRoom.bedCount, occupiedBeds: 0 });
  await page.getByLabel('订单操作原因').fill('合成取消演练');
  await page.getByRole('button', { name: '取消待入住预订', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('已取消');
  expect(await roomState()).toMatchObject({ baseState: 'AVAILABLE', heldBeds: 0, occupiedBeds: 0 });
  const cancelled = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${before.id}`)).json()).reservation;
  expect(cancelled.stays.find((stay) => stay.id === originalStay?.id)?.status).toBe('CANCELLED');

  await newDraft(page, ['合成占房访客'], '2027-05-01', '2027-05-03'); await create(page);
  const blockingId = page.url().split('/').at(-1)!;
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await manualRows(page, [{ roomId: ownRoom.id, members: ['合成占房访客'] }]);
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await page.getByRole('button', { name: '确认分房', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  await page.goto(`/reservations/${before.id}`);
  await page.getByLabel('订单操作原因').fill('合成冲突恢复演练');
  const rejected = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/reservations/${before.id}/restore`));
  await page.getByRole('button', { name: '恢复此次取消', exact: true }).click();
  const rejection = await rejected;
  expect(rejection.status()).toBe(409); expect(await rejection.json()).toMatchObject({ code: 'ALLOCATION_CONFLICT' });
  await expect(page.getByTestId('reservation-summary')).toContainText('已取消');
  const unchanged = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${before.id}`)).json()).reservation;
  expect(unchanged.version).toBe(cancelled.version);
  expect(unchanged.stays.find((stay) => stay.id === originalStay?.id)?.status).toBe('CANCELLED');

  await page.goto(`/reservations/${blockingId}`);
  await page.getByLabel('订单操作原因').fill('合成释放冲突房间');
  await page.getByRole('button', { name: '取消待入住预订', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('已取消');
  expect(await roomState()).toMatchObject({ baseState: 'AVAILABLE', heldBeds: 0, occupiedBeds: 0 });
  await page.goto(`/reservations/${before.id}`);
  await page.getByLabel('订单操作原因').fill('合成恢复演练');
  await page.getByRole('button', { name: '恢复此次取消', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待入住');
  const restored = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${before.id}`)).json()).reservation;
  expect(restored.stays.find((stay) => stay.id === originalStay?.id)).toMatchObject({ roomId: ownRoom.id, status: 'RESERVED' });
  expect(await roomState()).toMatchObject({ baseState: 'HELD', heldBeds: ownRoom.bedCount, occupiedBeds: 0 });
});

test('IAM-02 RES-01：保洁不能读取预订名单', async ({ page }) => {
  await login(page, '合成保洁');
  await expect(page.getByRole('link', { name: '预订与分房', exact: true })).toHaveCount(0);
  await page.goto('/reservations');
  await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面' })).toBeVisible();
});

test('手机真实订单前三字段、完整订单号复制与原 UUID 详情导航', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await login(page); await newDraft(page, [`合成表格访客${crypto.randomUUID().slice(0, 8)}`], '2031-06-01', '2031-06-03'); await create(page);
  const { ReservationResponseSchema } = await import('@hms/contracts');
  const id = page.url().split('/').at(-1)!;
  const reservation = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${id}`)).json()).reservation;
  await page.goto('/reservations');
  const table = page.getByTestId('reservations-table');
  const row = table.locator(`tr[data-reservation-id="${id}"]`);
  await expect(table).toHaveAttribute('aria-busy', 'false');
  for (let pageNumber = 0; pageNumber < 10 && await row.count() === 0; pageNumber++) {
    await table.getByRole('button', { name: '加载更多订单', exact: true }).click();
    await expect(table).toHaveAttribute('aria-busy', 'false');
  }
  await expect(row).toHaveCount(1);
  await expect(row.locator('td.data-table-primary:visible')).toHaveCount(3);
  await expect(row.locator('.data-table-mobile-label:visible')).toHaveText(['订单短号', '联系人或团队', '日期']);
  const link = row.getByRole('link', { name: shortReference(reservation.reference), exact: true });
  await expect(link).toHaveAttribute('title', reservation.reference); await expect(link).toHaveAttribute('href', `/reservations/${id}`);
  const toggle = row.getByRole('button', { name: '展开', exact: true });
  const detailId = await toggle.getAttribute('aria-controls');
  expect(detailId).not.toBeNull();
  await toggle.focus(); await toggle.press('Enter');
  const detail = page.locator(`[id="${detailId}"]`);
  await expect(detail).toContainText(`完整订单号：${reservation.reference}`);
  await expect(detail).toContainText('名单 1 人');
  await detail.getByRole('button', { name: '复制完整订单号', exact: true }).click();
  await expect(detail.getByRole('status')).toHaveText('完整订单号已复制。');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reservation.reference);
  await detail.getByRole('button', { name: '复制完整订单号', exact: true }).press('Escape');
  await expect(detail).toBeHidden(); await expect(row.getByRole('button', { name: '展开', exact: true })).toBeFocused();
  await row.getByRole('link', { name: '查看订单 →', exact: true }).click(); await expect(page).toHaveURL(new RegExp(`/reservations/${id}$`));
  await expect(page.getByTestId('reservation-summary')).toContainText(reservation.reference);
  await page.getByTestId('reservation-summary').getByRole('button', { name: '复制完整订单号', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reservation.reference);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('契约夹具：200 行按服务端顺序追加 full after，未知人数与来源撤销可核对', async ({ page }) => {
  await login(page);
  const { ReservationsResponseSchema } = await import('@hms/contracts');
  const original = ReservationsResponseSchema.parse(await (await page.request.get('/api/reservations')).json()).reservations[0];
  expect(original).toBeDefined();
  const rows: ReturnType<typeof ReservationsResponseSchema.parse>['reservations'] = Array.from({ length: 201 }, (_, index) => ({ ...original!, id: crypto.randomUUID(), reference: `XH-${index % 2 ? 'A' : 'Z'}${String(201 - index).padStart(7, '0')}-SYNTHETIC-${index}`, source: 'FRONT_DESK' as const, mode: 'PERSON' as const, contact: { name: `合成表格联系人${index + 1}`, phone: null }, team: null, memberCount: 1, unassignedCount: 1, approval: null }));
  const first = { ...rows[0]!, mode: 'ROOM_BLOCK' as const, memberCount: 0, unassignedCount: 0, approval: { inboxId: crypto.randomUUID(), instanceReference: '合成撤销来源', sourceState: 'REVOKED' as const, revokedAt: new Date().toISOString(), approvalLink: null } };
  rows[0] = first;
  const after = rows[199]!.id;
  const pageOne = ReservationsResponseSchema.parse({ reservations: rows.slice(0, 200), nextCursor: after });
  const pageTwo = ReservationsResponseSchema.parse({ reservations: rows.slice(200), nextCursor: null });
  const queries: (string | null)[] = [];
  await page.route(/\/api\/reservations(?:\?.*)?$/, async route => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    const value = new URL(route.request().url()).searchParams.get('after'); queries.push(value);
    expect(value === null || value === after).toBe(true);
    await route.fulfill({ json: value === after ? pageTwo : pageOne });
  });
  await page.goto('/reservations');
  const table = page.getByTestId('reservations-table'); const records = table.getByTestId('reservation-row');
  await expect(records).toHaveCount(200);
  expect(await records.evaluateAll(elements => elements.map(element => element.getAttribute('data-reservation-id')))).toEqual(pageOne.reservations.map(row => row.id));
  await expect(records.first()).toContainText('来源审批已撤销或终止 · 请核对');
  await records.first().getByRole('button', { name: '展开', exact: true }).click();
  const details = page.locator(`[id="${await records.first().getByRole('button', { name: '收起', exact: true }).getAttribute('aria-controls')}"]`);
  await expect(details).toContainText('实际人数未登记'); await expect(details).toContainText('名单 0 人');
  await table.getByRole('button', { name: '加载更多订单', exact: true }).click(); await expect(records).toHaveCount(201);
  expect(queries).toEqual([null, after]);
  expect(await records.evaluateAll(elements => elements.map(element => element.getAttribute('data-reservation-id')))).toEqual(rows.map(row => row.id));
  await expect(table.getByRole('button', { name: '加载更多订单', exact: true })).toHaveCount(0);
  await expect(table.getByRole('button', { name: /下一页|跳转/ })).toHaveCount(0);
});

async function inventoryFixture(page: Page, suffix: string, keyMode: 'NONE' | 'MANUAL' = 'NONE') {
  suffix = `${suffix}-${crypto.randomUUID().slice(0, 8)}`;
  const { SessionResponseSchema, BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema } = await import('@hms/contracts');
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  async function post(path: string, data: object): Promise<unknown> {
    const response = await page.request.post(`/api${path}`, { data, headers: { origin: 'http://127.0.0.1:5173', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() } });
    expect(response.status()).toBe(201); const body: unknown = await response.json(); return body;
  }
  const building = BuildingResponseSchema.parse(await post('/buildings', { name: `合成分房${suffix}`, keyMode })).building;
  const floor = FloorResponseSchema.parse(await post('/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 })).floor;
  const type = RoomTypeResponseSchema.parse(await post('/room-types', { name: `合成分房型${suffix}`, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
  const rooms = [];
  for (const [number, bedCount, genderPolicyOverride] of [['单甲', 1, null], ['单乙', 1, null], ['单丙', 1, null], ['三人', 3, null], ['四人', 4, null], ['双甲', 2, null], ['双乙', 2, null], ['女众', 3, 'FEMALE']] as const) {
    rooms.push(RoomResponseSchema.parse(await post('/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number, bedCount, genderPolicyOverride, lockCode: null, tags: [], position: null })).room);
  }
  return { rooms };
}
async function manualRows(page: Page, rows: { roomId: string; members: string[]; shared?: boolean }[]) {
  for (const [index, row] of rows.entries()) {
    await page.getByRole('button', { name: '添加分房行', exact: true }).click();
    await page.getByLabel(`第 ${index + 1} 间房间`, { exact: true }).selectOption(row.roomId);
    if (row.shared) await page.getByLabel(`第 ${index + 1} 间用房方式`).selectOption('SHARED');
    for (const member of row.members) {
      const target = page.getByLabel(`${member}安排到`);
      const value = await target.locator('option').nth(index + 1).getAttribute('value');
      if (!value) throw new Error('Missing row identity'); await target.selectOption(value);
    }
  }
}

test('ALLOC-01 ALLOC-03：三访客四种安排、包房拼房及男女与容量拒绝', async ({ page }) => {
  test.setTimeout(90_000); await login(page, '合成管理员');
  const fixture = await inventoryFixture(page, `${test.info().project.name}-四方案`);
  const room = (number: string) => { const found = fixture.rooms.find((item) => item.number === number); if (!found) throw new Error('Missing synthetic room'); return found.id; };
  const names = ['合成安排甲', '合成安排乙', '合成安排丙'];
  const scenarios = [
    [{ roomId: room('单甲'), members: [names[0]!] }, { roomId: room('单乙'), members: [names[1]!] }, { roomId: room('单丙'), members: [names[2]!] }],
    [{ roomId: room('三人'), members: names }],
    [{ roomId: room('四人'), members: names }],
    [{ roomId: room('四人'), members: names, shared: true }],
    [{ roomId: room('双甲'), members: names.slice(0, 2) }, { roomId: room('双乙'), members: names.slice(2), shared: true }],
  ];
  for (const [index, scenario] of scenarios.entries()) {
    await newDraft(page, names, `2028-0${index + 1}-01`, `2028-0${index + 1}-03`); await create(page);
    await page.getByRole('button', { name: '安排房间', exact: true }).click(); await manualRows(page, scenario);
    await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
    await expect(page.getByTestId('allocation-preview')).toContainText('可以确认');
    await page.getByRole('button', { name: '确认分房', exact: true }).click();
    await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
    const { ReservationResponseSchema } = await import('@hms/contracts');
    const data = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${page.url().split('/').at(-1)}`)).json()).reservation;
    expect(data.stays.filter((stay) => stay.status === 'RESERVED')).toHaveLength(scenario.length);
    expect(data.members).toHaveLength(3);
    if (index === 2 || index === 3) expect(data.stays[0]?.heldBedIds).toHaveLength(index === 2 ? 4 : 3);
  }
  await newDraft(page, [...names, '合成安排丁'], '2028-07-01', '2028-07-03'); await create(page);
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await manualRows(page, [{ roomId: room('三人'), members: [...names, '合成安排丁'] }]);
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('床位');
  await expect(page.getByRole('button', { name: '确认分房', exact: true })).toHaveCount(0);
  await page.getByLabel('第 1 间房间', { exact: true }).selectOption(room('女众'));
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('这是女众房，请为男众选择其他房间');
});

test('RES-02：无房卡楼栋一步办完成功，人工卡条件未满足时整单拒绝', async ({ page }) => {
  test.setTimeout(60_000); await login(page, '合成管理员');
  const noKey = await inventoryFixture(page, `${test.info().project.name}-一步无卡`);
  const manual = await inventoryFixture(page, `${test.info().project.name}-一步人工`, 'MANUAL');
  const from = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const next = new Date(`${from}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 2); const to = next.toISOString().slice(0, 10);
  for (const [fixture, allowed] of [[noKey, true], [manual, false]] as const) {
    await newDraft(page, ['合成一步访客'], from, to);
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
    await page.getByRole('checkbox', { name: '散客一步办完：建单、分房与入住一并提交' }).check();
    await manualRows(page, [{ roomId: fixture.rooms[0]!.id, members: ['合成一步访客'] }]);
    await page.getByRole('button', { name: '确认一步办完', exact: true }).click();
    if (allowed) {
      await expect(page.getByRole('heading', { name: '预订详情', exact: true })).toBeVisible();
      await expect(page.locator('.stay-list')).toContainText('已入住');
    } else {
      await expect(page.getByRole('alert')).toContainText('房卡');
      await expect(page.getByRole('heading', { name: '新建预订', exact: true })).toBeVisible();
    }
  }
});

test('RES-05：三房单独未使用的历史，不随整单取消恢复复活', async ({ page }) => {
  test.setTimeout(60_000); await login(page, '合成管理员');
  const fixture = await inventoryFixture(page, `${test.info().project.name}-恢复来源`);
  const names = ['合成来源甲', '合成来源乙', '合成来源丙'];
  await newDraft(page, names, '2029-02-01', '2029-02-03'); await create(page);
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await manualRows(page, names.map((name, index) => ({ roomId: fixture.rooms[index]!.id, members: [name] })));
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await page.getByRole('button', { name: '确认分房', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  await page.locator('.stay-card').filter({ hasText: '单甲' }).getByRole('button', { name: '更正未使用', exact: true }).click();
  await page.getByLabel('办理原因', { exact: true }).fill('合成单间未使用');
  await page.getByRole('button', { name: '确认未使用', exact: true }).click();
  await expect(page.locator('.stay-card').filter({ hasText: '单甲' })).toContainText('未使用');
  await page.getByLabel('订单操作原因').fill('合成整单取消');
  await page.getByRole('button', { name: '取消待入住预订', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('已取消');
  await page.getByRole('button', { name: '恢复此次取消', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待入住');
  const { ReservationResponseSchema } = await import('@hms/contracts');
  const data = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${page.url().split('/').at(-1)}`)).json()).reservation;
  expect(data.stays.filter((stay) => stay.status === 'RESERVED')).toHaveLength(2);
  expect(data.stays.some((stay) => stay.roomId === fixture.rooms[0]!.id && stay.status === 'RESERVED')).toBe(false);
  expect(data.stays.some((stay) => stay.roomId === fixture.rooms[0]!.id && stay.status === 'UNUSED')).toBe(true);
});

test('RES-03 RES-07：修改预订保留受保护证件，显式清除后不再展示', async ({ page }) => {
  await login(page); await newDraft(page, ['合成证件修改访客'], '2029-03-01', '2029-03-03');
  const documentNumber = `SYNTH${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  await page.getByLabel('第 1 位证件处理').selectOption('SET');
  await page.getByLabel('第 1 位证件类型').selectOption('PASSPORT');
  await page.getByLabel('第 1 位证件号码').fill(documentNumber); await create(page);
  await page.getByRole('button', { name: '修改日期与名单', exact: true }).click();
  await expect(page.getByRole('heading', { name: '修改预订名单', exact: true })).toBeVisible();
  await expect(page.getByTestId('member-1')).toContainText('护照已保护');
  await expect(page.getByLabel('第 1 位证件号码')).toHaveCount(0);
  await page.getByLabel('备注', { exact: true }).fill('合成名单修改核对');
  await page.getByLabel('计划离开').fill('2029-03-04');
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
  await page.getByRole('button', { name: '保存订单修改', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('合成名单修改核对');
  await expect(page.getByTestId('reservation-summary')).toContainText('2029-03-04');
  await expect(page.getByTestId('reservation-members')).toContainText('护照');
  expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain(documentNumber);
  await page.getByRole('button', { name: '修改日期与名单', exact: true }).click();
  await page.getByLabel('第 1 位证件处理').selectOption('CLEAR');
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
  await page.getByRole('button', { name: '保存订单修改', exact: true }).click();
  await expect(page.getByTestId('reservation-members')).not.toContainText('护照');
  await expect(page.getByTestId('reservation-members').getByRole('cell').nth(3)).toHaveText('未登记');
});

test('RES-06 ALLOC-05：迟到的旧订单读取不能覆盖刚确认的分房', async ({ page }) => {
  await login(page); await newDraft(page, ['合成迟到读取访客'], '2029-04-01', '2029-04-03'); await create(page);
  const reservationId = page.url().split('/').at(-1);
  let release: (() => void) | undefined; let captured: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const received = new Promise<void>((resolve) => { captured = resolve; });
  await page.route(`**/api/reservations/${reservationId}`, async (route) => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    const response = await route.fetch(); captured?.(); await held;
    await route.fulfill({ response }).catch(() => undefined);
  }, { times: 1 });
  await page.getByRole('button', { name: '刷新订单', exact: true }).click(); await received;
  await page.getByRole('button', { name: '安排房间', exact: true }).click();
  await page.getByRole('button', { name: '全部住一间', exact: true }).click();
  await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
  await page.getByRole('button', { name: '确认分房', exact: true }).click();
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  release?.();
  await expect(page.getByRole('button', { name: '刷新订单', exact: true })).not.toHaveClass(/is-loading/);
  await expect(page.getByTestId('reservation-summary')).toContainText('待分房 0 人');
  await expect(page.locator('.stay-list')).toContainText('待入住');
});
