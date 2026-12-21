import { shot, testWithShots } from './helpers/shots.js';
import { expect, test, type Page } from '@playwright/test';
import { BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, SessionResponseSchema, DraftResponseSchema, ReservationResponseSchema, StayOperationResponseSchema, TaskResponseSchema, TaskPageSchema, TaskOperationReceiptSchema } from '@hms/contracts';
import { expectSignedIn, logout } from './helpers/session.js';

async function login(page: Page, name = '合成管理员') {
  await page.goto('/login');
  await page.getByLabel('合成身份').selectOption({ label: name });
  await page.getByRole('button', { name: '使用合成身份进入', exact: true }).click();
  await expectSignedIn(page);
}
function day(offset = 0) { return new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10); }
async function write(page: Page, path: string, data: object, method: 'POST' | 'PUT' = 'POST') {
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  const response = await page.request.fetch(`/api${path}`, { method, data, headers: { origin: 'http://127.0.0.1:5173', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() } });
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
  return await response.json() as unknown;
}
async function room(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const building = BuildingResponseSchema.parse(await write(page, '/buildings', { name: `合成首页楼${suffix}`, keyMode: 'NONE' })).building;
  const floor = FloorResponseSchema.parse(await write(page, '/floors', { buildingId: building.id, name: '合成首页层', sortOrder: 1 })).floor;
  const type = RoomTypeResponseSchema.parse(await write(page, '/room-types', { name: `合成首页型${suffix}`, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
  return RoomResponseSchema.parse(await write(page, '/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number: `合成首页房${suffix}`, bedCount: 1, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room;
}
async function inspection(page: Page) {
  const fixture = await room(page);
  return TaskResponseSchema.parse(await write(page, '/tasks', { roomId: fixture.id, expectedRoomVersion: fixture.version, type: 'INSPECTION', description: '合成首页巡房', closure: null })).task;
}
async function cleaning(page: Page) {
  const fixture = await room(page), draftId = crypto.randomUUID(), memberId = crypto.randomUUID();
  const draft = DraftResponseSchema.parse(await write(page, `/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during: { from: day(), to: day(2) }, contact: null, referrer: null, remarks: '合成首页退房前置', members: [{ id: memberId, personId: null, name: '合成首页访客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] } }, 'PUT')).draft;
  const reservation = ReservationResponseSchema.parse(await write(page, '/reservations', { draftId, draftVersion: draft.version })).reservation;
  const allocated = ReservationResponseSchema.parse(await write(page, `/reservations/${reservation.id}/allocation/commit`, { expectedVersion: reservation.version, placements: [{ clientId: crypto.randomUUID(), roomId: fixture.id, roomVersion: fixture.version, during: reservation.during, mode: 'PERSON', allocationMode: 'EXCLUSIVE', memberIds: [memberId] }] })).reservation;
  const stay = allocated.stays[0]!;
  const arrived = StayOperationResponseSchema.parse(await write(page, `/reservations/${reservation.id}/stays/check-in`, { expectedVersion: allocated.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }], occurrence: { kind: 'NOW' } })).reservation;
  const result = StayOperationResponseSchema.parse(await write(page, `/reservations/${reservation.id}/stays/check-out`, { expectedVersion: arrived.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: arrived.stays[0]!.version, returnCardIds: [], capacityDisposition: 'RELEASE' }], occurrence: { kind: 'NOW' } }));
  expect(result.cleaningTasks).toHaveLength(1);
  return result.cleaningTasks[0]!.id;
}
function taskRow(page: Page, id: string) { return page.locator(`[data-testid="housekeeping-task"][data-task-id="${id}"]`); }
async function storedKey(page: Page, id: string) {
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  return `hms:reservation-operation:${session.staff.id}:task:${id}`;
}
async function readStored(page: Page, key: string) { return await page.evaluate(key => sessionStorage.getItem(key), key); }

test('HK-03 今日保洁显示全寺任务，领取后开始，完成保留明确确认与只读阻断', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const available = await inspection(page), assigned = await inspection(page);
  await write(page, `/tasks/${assigned.id}/assign`, { expectedVersion: assigned.version, assigneeId: '00000000-0000-4000-8000-000000000002' });
  await logout(page); await login(page, '合成保洁');
  await expect(page.getByTestId('housekeeping-home')).toBeVisible();
  const current = taskRow(page, available.id), blocked = taskRow(page, assigned.id);
  await expect(current).toBeVisible(); await expect(blocked).toBeVisible();
  await expect(blocked.getByRole('button')).toHaveCount(0);
  await expect(blocked.getByRole('link', { name: '查看任务详情 →', exact: true })).toBeVisible();
  await page.route('**/api/tasks', async route => { await route.abort('connectionfailed'); }, { times: 1 });
  await page.getByTestId('housekeeping-home').getByRole('button', { name: '刷新任务', exact: true }).click();
  await expect(page.getByTestId('housekeeping-home').getByRole('alert')).toBeVisible();
  await expect(current.getByRole('button', { name: '领取任务', exact: true })).toBeDisabled();
  await page.getByTestId('housekeeping-home').getByRole('button', { name: '刷新任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '领取任务', exact: true })).toBeEnabled();
  await current.getByRole('button', { name: '领取任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '开始任务', exact: true })).toBeVisible();
  await expect(current.getByRole('button', { name: '领取任务', exact: true })).toHaveCount(0);
  await current.getByRole('button', { name: '开始任务', exact: true }).click();
  await expect(current.getByTestId('home-task-status')).toHaveText('进行中');
  await current.getByRole('button', { name: '完成任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '确认完成任务', exact: true })).toBeDisabled();
  await current.getByRole('button', { name: '返回核对', exact: true }).click();
  expect(TaskResponseSchema.parse(await (await page.request.get(`/api/tasks/${available.id}`)).json()).task.status).toBe('IN_PROGRESS');
  await current.getByRole('button', { name: '完成任务', exact: true }).click();
  await current.getByLabel('确认此房巡房已实际完成', { exact: true }).check();
  await current.getByRole('button', { name: '确认完成任务', exact: true }).click();
  await expect(current).toHaveCount(0);
  expect(TaskResponseSchema.parse(await (await page.request.get(`/api/tasks/${available.id}`)).json()).task.completedBy?.name).toBe('合成保洁');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('HK-01 HK-04 INV-G 首页完成丢响应后已完成任务仍按原编号核对，NOT_FOUND与资料失败不丢入口', async ({ page }) => {
  await login(page);
  const id = await cleaning(page), other = await inspection(page);
  await logout(page); await login(page, '合成保洁');
  const current = taskRow(page, id), key = await storedKey(page, id);
  await current.getByRole('button', { name: '领取任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '开始任务', exact: true })).toBeVisible();
  await current.getByRole('button', { name: '开始任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '完成任务', exact: true })).toBeVisible();
  await current.getByRole('button', { name: '完成任务', exact: true }).click();
  await current.getByLabel('确认此房清扫已实际完成', { exact: true }).check();
  let originalKey = '';
  await page.route(`**/api/tasks/${id}/complete`, async route => { originalKey = route.request().headers()['idempotency-key'] ?? ''; await route.fetch(); await route.abort('connectionfailed'); }, { times: 1 });
  await current.getByRole('button', { name: '确认完成任务', exact: true }).click();
  await expect(current.getByRole('alert')).toContainText('结果待核对');
  expect(originalKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(await readStored(page, key)).toBe(originalKey);
  const done = TaskResponseSchema.parse(await (await page.request.get(`/api/tasks/${id}`)).json());
  expect(done.task.status).toBe('DONE'); expect(done.task.allowedActions).toHaveLength(0); expect(done.roomState.baseState).toBe('AVAILABLE');
  expect(TaskPageSchema.parse(await (await page.request.get('/api/tasks')).json()).tasks.some(task => task.id === id)).toBe(false);
  await page.reload();
  await expect(current.getByTestId('home-task-status')).toHaveText('已完成');
  await expect(current.getByRole('button', { name: '用原请求核对', exact: true })).toBeVisible();
  expect(await readStored(page, key)).toBe(originalKey);
  let otherKey = '';
  await page.route(`**/api/tasks/${other.id}/claim`, async route => { otherKey = route.request().headers()['idempotency-key'] ?? ''; await route.continue(); }, { times: 1 });
  await taskRow(page, other.id).getByRole('button', { name: '领取任务', exact: true }).click();
  await expect(taskRow(page, other.id).getByRole('button', { name: '开始任务', exact: true })).toBeEnabled();
  expect(otherKey).not.toBe(originalKey); expect(await readStored(page, key)).toBe(originalKey);
  const detailPath = `/api/tasks/${id}`;
  let interruptedDetailReads = 0;
  await page.route(`**${detailPath}`, async route => {
    expect(route.request().method()).toBe('GET');
    expect(new URL(route.request().url()).pathname).toBe(detailPath);
    ++interruptedDetailReads;
    await route.abort('connectionfailed');
  }, { times: 1 });
  await page.reload();
  await expect(current).toContainText('连接中断，暂时无法读取最新资料');
  expect(interruptedDetailReads).toBe(1);
  await expect(current.getByRole('button', { name: '用原请求核对', exact: true })).toBeVisible();
  const receiptPath = `/api/tasks/${id}/operations/${originalKey}`;
  let missingReads = 0;
  await page.route(`**${receiptPath}`, async route => {
    expect(route.request().method()).toBe('GET');
    ++missingReads;
    await route.fulfill({ json: { state: 'NOT_FOUND' } });
  });
  const missingReceipt = page.waitForResponse(response => new URL(response.url()).pathname === receiptPath);
  await current.getByRole('button', { name: '用原请求核对', exact: true }).click();
  expect(TaskOperationReceiptSchema.parse(await (await missingReceipt).json())).toEqual({ state: 'NOT_FOUND' });
  await expect(current).toContainText('不能判定原操作未执行');
  expect(missingReads).toBe(1);
  expect(await readStored(page, key)).toBe(originalKey);
  await page.unroute(`**${receiptPath}`);
  const receipt = page.waitForResponse(response => new URL(response.url()).pathname === receiptPath);
  await current.getByRole('button', { name: '用原请求核对', exact: true }).click();
  const receiptResponse = await receipt;
  expect(receiptResponse.ok()).toBe(true);
  const recoveredReceipt = TaskOperationReceiptSchema.parse(await receiptResponse.json());
  expect(recoveredReceipt.state).toBe('COMPLETED');
  if (recoveredReceipt.state === 'COMPLETED') expect(TaskResponseSchema.parse(recoveredReceipt.body).task.id).toBe(id);
  await expect(current).toHaveCount(0);
  expect(await readStored(page, key)).toBeNull();
  expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain('合成首页访客');
});

test('IAM-04 INV-G 首页写入迟到且退出换身份不能清原编号，回保洁后才能核对', async ({ page }) => {
  await login(page); const task = await inspection(page);
  await logout(page); await login(page, '合成保洁');
  const key = await storedKey(page, task.id);
  let received = false, finished = false, writeKey = '';
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/tasks/${task.id}/claim`, async route => {
    writeKey = route.request().headers()['idempotency-key'] ?? '';
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    expect(TaskResponseSchema.parse(await response.json()).task.assignee?.name).toBe('合成保洁');
    received = true;
    await released;
    try { await route.fulfill({ response }); } catch { /* A hard navigation can abort the old document's response. */ }
    finished = true;
  }, { times: 1 });
  try {
    await taskRow(page, task.id).getByRole('button', { name: '领取任务', exact: true }).click();
    await expect.poll(() => received).toBe(true);
    const originalKey = await readStored(page, key); expect(originalKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(originalKey).toBe(writeKey);
    await logout(page); await login(page, '合成前台');
    release(); await expect.poll(() => finished).toBe(true);
    await expect(page.getByTestId('housekeeping-home')).toHaveCount(0);
    expect(await readStored(page, key)).toBe(originalKey);
    await logout(page); await login(page, '合成保洁');
    const current = taskRow(page, task.id);
    await expect(current.getByRole('button', { name: '用原请求核对', exact: true })).toBeVisible();
    const receipt = page.waitForResponse(response => new URL(response.url()).pathname === `/api/tasks/${task.id}/operations/${originalKey}`);
    await current.getByRole('button', { name: '用原请求核对', exact: true }).click();
    const recoveredReceipt = TaskOperationReceiptSchema.parse(await (await receipt).json());
    expect(recoveredReceipt.state).toBe('COMPLETED');
    if (recoveredReceipt.state === 'COMPLETED') expect(TaskResponseSchema.parse(recoveredReceipt.body).task.id).toBe(task.id);
    await expect(current.getByRole('button', { name: '开始任务', exact: true })).toBeEnabled();
    expect(await readStored(page, key)).toBeNull();
  } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('INV-G 完成写入回包前刷新首页不销毁唯一任务操作，确认结果后才移除', async ({ page }) => {
  await login(page); const task = await inspection(page);
  await logout(page); await login(page, '合成保洁');
  const current = taskRow(page, task.id), key = await storedKey(page, task.id);
  await current.getByRole('button', { name: '领取任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '开始任务', exact: true })).toBeEnabled();
  await current.getByRole('button', { name: '开始任务', exact: true }).click();
  await expect(current.getByRole('button', { name: '完成任务', exact: true })).toBeEnabled();
  await current.getByRole('button', { name: '完成任务', exact: true }).click();
  await current.getByLabel('确认此房巡房已实际完成', { exact: true }).check();
  let received!: () => void, release!: () => void;
  const captured = new Promise<void>(resolve => { received = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/tasks/${task.id}/complete`, async route => { const response = await route.fetch(); received(); await released; await route.fulfill({ response }); }, { times: 1 });
  try {
    await current.getByRole('button', { name: '确认完成任务', exact: true }).click();
    await captured;
    const originalKey = await readStored(page, key); expect(originalKey).toMatch(/^[0-9a-f-]{36}$/);
    const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tasks');
    await page.getByTestId('housekeeping-home').getByRole('button', { name: '刷新任务', exact: true }).click();
    expect(TaskPageSchema.parse(await (await refresh).json()).tasks.some(item => item.id === task.id)).toBe(false);
    await expect(current).toHaveCount(1);
    await expect(current.getByRole('button', { name: '确认完成任务', exact: true })).toBeDisabled();
    expect(await readStored(page, key)).toBe(originalKey);
    const response = page.waitForResponse(value => value.url().endsWith(`/api/tasks/${task.id}/complete`));
    release(); await response;
    await expect(current).toHaveCount(0);
    expect(await readStored(page, key)).toBeNull();
    expect(TaskResponseSchema.parse(await (await page.request.get(`/api/tasks/${task.id}`)).json()).task.status).toBe('DONE');
  } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('IAM-02 我的资料读取失败仍可查看服务器岗位权限并刷新', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, '合成保洁');
  await page.route('**/api/account', async route => { await route.abort('connectionfailed'); }, { times: 1 });
  await page.goto('/my');
  const permissions = page.getByTestId('my-permissions');
  await expect(permissions).toContainText('合成保洁');
  await expect(permissions.getByRole('button', { name: '刷新岗位', exact: true })).toBeVisible();
  await permissions.getByText('查看当前岗位权限', { exact: true }).click();
  await expect(permissions.getByRole('heading', { name: '当前可用权限', exact: true })).toBeVisible();
  await expect(permissions.getByRole('link', { name: '前往员工与岗位 →', exact: true })).toHaveCount(0);
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session');
  await permissions.getByRole('button', { name: '刷新岗位', exact: true }).click();
  expect((await refreshed).ok()).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

testWithShots('HK-06 保洁登录即见任务，台账、历史、订单和客档地址拒绝访问', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  const reads: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/card-batches') reads.push(request.url()); });
  await login(page, '合成保洁');
  await expect(page).toHaveURL(/\/$/);
  expect(reads).toEqual([]);
  await expect(page.getByTestId('housekeeping-home')).toBeVisible();
  await expect(page.getByTestId('card-ledger')).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: '手机导航', exact: true });
  await expect(nav.locator(':scope > a, :scope > button')).toHaveText(['我的任务', '房态与清扫']);
  await expect(nav.getByRole('link', { name: '我的任务', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: '预订与分房', exact: true })).toHaveCount(0);
  for (const path of ['/key-cards', '/card-ledger/import', '/History/', '/reservations', '/reservations/example', '/people', '/people/example']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/forbidden$/);
    await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面', exact: true })).toBeVisible();
  }
  await nav.getByRole('link', { name: '我的任务', exact: true }).click();
  await expect(page.getByTestId('housekeeping-home')).toBeVisible();
  await shot(page, 'housekeeping-mobile.png');
});
