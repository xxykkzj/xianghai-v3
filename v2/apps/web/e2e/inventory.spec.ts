import { shot, testWithShots } from './helpers/shots.js';
import { expectSignedIn } from './helpers/session.js';
import { expect, test, type Page } from '@playwright/test';
import { BuildingResponseSchema, CardBatchResponseSchema, RoomTypeResponseSchema, TaskPageSchema, TaskResponseSchema, FloorResponseSchema, RoomResponseSchema, SessionResponseSchema } from '@hms/contracts';
import { syntheticFloorPlan } from '../../../tools/uat-data/src/inventory.js';
import { reportLogin, reportWrite } from './helpers/reports.js';

const buildingA = '10000000-0000-4000-8000-000000000001';
const floorA1 = '20000000-0000-4000-8000-000000000001';
const floorA2 = '20000000-0000-4000-8000-000000000002';
const roomA101 = '40000000-0000-4000-8000-000000000001';

async function login(page: Page, name = '合成管理员') {
  await page.goto('/login');
  await page.getByLabel('合成身份').selectOption({ label: name });
  await page.getByRole('button', { name: '使用合成身份进入' }).click();
  await expectSignedIn(page);
}

async function selectFloorA(page: Page) {
  await page.getByLabel('楼栋', { exact: true }).selectOption(buildingA);
  await page.getByLabel('楼层', { exact: true }).selectOption(floorA1);
  await expect(page.getByTestId('current-floor')).toContainText('1层');
}

test.describe.configure({ mode: 'serial' });

test('INV-04 INV-05：楼层汇总、用途分离、360px 与客房详情', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await login(page);
  await page.getByRole('navigation', { name: '手机导航', exact: true }).getByRole('link', { name: '房态与清扫', exact: true }).click();
  await selectFloorA(page);
  await expect(page.getByTestId('floor-totals')).toContainText('8 间客房');
  await expect(page.getByTestId('floor-totals')).toContainText('18 张床');
  await expect(page.getByTestId('floor-totals')).toContainText('1 间非客房');
  await page.getByRole('button', { name: /A101.*可入住/ }).click();
  const detail = page.getByRole('dialog', { name: '合成演练A楼 A101' });
  await expect(detail).toContainText('1 张床');
  await expect(detail).toContainText('在住人数：0');
  await expect(detail).toContainText('住宿性别');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await detail.getByRole('button', { name: '关闭详情' }).click();
  await page.goto('/inventory');
  const panels=page.locator('.inventory-panels > .inventory-panel');await expect(panels).toHaveCount(3);
  const positions=await panels.evaluateAll(nodes=>nodes.map(node=>({title:node.querySelector('h2')?.textContent,top:node.getBoundingClientRect().top})));
  expect(positions.map(panel=>panel.title)).toEqual(['楼栋与楼层','房型','房间与床位']);
  expect(positions[0]!.top).toBeLessThan(positions[2]!.top);expect(positions[2]!.top).toBeLessThan(positions[1]!.top);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('INV-05：迟到的 A 楼层响应不能覆盖 B 楼层', async ({ page }) => {
  await login(page);
  await page.goto('/rooms'); await selectFloorA(page);
  await expect(page.getByRole('button', { name: /A101.*可入住/ })).toBeVisible();
  let release: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let received: (() => void) | undefined;
  const requested = new Promise<void>((resolve) => { received = resolve; });
  await page.route(`**/api/floors/${floorA1}/rooms?**`, async (route) => {
    const response = await route.fetch();
    received?.();
    await blocked;
    await route.fulfill({ response }).catch(() => undefined);
  }, { times: 1 });
  await page.getByRole('button', { name: '刷新房态' }).click();
  await requested;
  await page.getByLabel('楼层', { exact: true }).selectOption(floorA2);
  await expect(page.getByRole('button', { name: /A201.*可入住/ })).toBeVisible();
  release?.();
  await expect(page.getByRole('button', { name: /A101.*可入住/ })).toHaveCount(0);
  await expect(page.getByTestId('current-floor')).toContainText('2层');
});

test('IAM-02 INV-05：保洁只有摘要，不读取门锁编码与房间详情', async ({ page }) => {
  await login(page, '合成保洁');
  const detailRequests: string[] = [];
  page.on('request', (req) => { if (/\/api\/rooms\/[^/]+$/.test(req.url())) detailRequests.push(req.url()); });
  await page.goto('/rooms'); await selectFloorA(page);
  await expect(page.getByRole('button', { name: /A101.*可入住/ })).toBeVisible();
  await page.getByRole('button', { name: /A101.*可入住/ }).click();
  await expect(page.getByRole('dialog', { name: '合成演练A楼 A101' })).toContainText('当前岗位仅可查看房态摘要');
  await expect(page.getByText('门锁编码', { exact: true })).toHaveCount(0);
  expect(detailRequests).toEqual([]);
  await page.goto('/inventory');
  await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面' })).toBeVisible();
});

test('INV-01 INV-G：新楼栋响应丢失，刷新后同键核对且只建立一次', async ({ page }) => {
  await login(page);
  await page.goto('/inventory');
  const name = `合成新楼-${test.info().project.name}`;
  await page.getByLabel('新楼栋名称').fill(name);
  const keys: (string | undefined)[] = [];
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/buildings')) keys.push(req.headers()['idempotency-key']); });
  await page.route('**/api/buildings', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    await route.fetch();
    await route.abort('connectionfailed');
  });
  await page.getByRole('button', { name: '新增楼栋', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  await page.unroute('**/api/buildings');
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  await page.getByRole('button', { name: '用原请求核对' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await expect(page.getByLabel('管理楼栋').locator('option').filter({ hasText: name })).toHaveCount(1);
  await page.getByRole('button', { name: '归档楼栋', exact: true }).click();
  await page.getByRole('button', { name: '确认归档', exact: true }).click();
  await expect(page.getByLabel('管理楼栋').locator('option').filter({ hasText: name })).toHaveCount(0);
});

test('INV-02：逐床编号变更保留床 ID，不能把其他字段误当作床数', async ({ page }) => {
  await login(page);
  await page.goto('/inventory');
  await page.getByLabel('管理楼栋').selectOption(buildingA);
  await page.getByLabel('管理楼层').selectOption(floorA1);
  await page.getByLabel('管理房间').selectOption(roomA101);
  await expect(page.getByLabel('床位编号')).toHaveValue('1号床');
  const before: unknown = await (await page.request.get(`/api/rooms/${roomA101}`)).json();
  await page.getByLabel('床位编号').fill('合成一号床');
  await page.getByRole('button', { name: '保存床位', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  const after: unknown = await (await page.request.get(`/api/rooms/${roomA101}`)).json();
  function bedId(value: unknown) {
    if (typeof value !== 'object' || value === null || !('room' in value)) throw new Error('缺少 room');
    const room = value.room;
    if (typeof room !== 'object' || room === null || !('beds' in room) || !Array.isArray(room.beds)) throw new Error('缺少 beds');
    const first: unknown = room.beds[0];
    if (typeof first !== 'object' || first === null || !('id' in first)) throw new Error('缺少 bed id');
    return first.id;
  }
  expect(bedId(after)).toBe(bedId(before));
  await expect(page.getByRole('button', { name: '保存床位', exact: true })).toBeEnabled();
  await page.getByLabel('床位编号').fill('1号床');
  await page.getByRole('button', { name: '保存床位', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
});

test('INV-03 INV-04：停用先核查再提交，取消后恢复事实房态', async ({ page }) => {
  await login(page, '合成前台');
  await page.goto('/rooms'); await selectFloorA(page);
  await page.getByRole('button', { name: /A101.*可入住/ }).click();
  const detail = page.getByRole('dialog', { name: '合成演练A楼 A101' });
  const date = await page.getByLabel('业务日期').inputValue();
  const next = new Date(`${date}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
  await detail.getByLabel('停用开始日期').fill(date);
  await detail.getByLabel('停用结束日期').fill(next.toISOString().slice(0, 10));
  await detail.getByLabel('停用原因').selectOption('MAINTENANCE');
  await detail.getByLabel('原因说明').fill('合成维修演练');
  await detail.getByRole('button', { name: '检查停用冲突' }).click();
  await expect(detail.getByRole('status')).toContainText('未发现冲突');
  await detail.getByRole('button', { name: '确认停用' }).click();
  await expect(detail).toContainText('已停用');
  await detail.getByLabel('取消原因').fill('合成演练结束');
  await detail.getByRole('button', { name: '取消停用', exact: true }).click();
  await expect(detail).toContainText('可入住');
});

test('INV-01：Excel 模板可下载，错误文件不产生成功提示', async ({ page }) => {
  await login(page);
  await page.goto('/inventory/import');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载 Excel 模板' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/);
  await page.getByLabel('Excel 文件').setInputFiles({ name: '错误.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('not an xlsx') });
  await page.getByRole('button', { name: '校验文件' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: '确认导入' })).toHaveCount(0);
});

test('INV-05：关闭详情后迟到响应不能覆盖新选中的房间', async ({ page }) => {
  await login(page); await page.goto('/rooms'); await selectFloorA(page);
  await expect(page.getByRole('button', { name: /A101.*可入住/ })).toBeVisible();
  let release: (() => void) | undefined; const delayed = new Promise<void>((resolve) => { release = resolve; });
  let ready: (() => void) | undefined; const received = new Promise<void>((resolve) => { ready = resolve; });
  await page.route(`**/api/rooms/${roomA101}?**`, async (route) => {
    const response = await route.fetch(); ready?.(); await delayed;
    await route.fulfill({ response }).catch(() => undefined);
  }, { times: 1 });
  await page.getByRole('button', { name: /A101.*可入住/ }).click();
  await received;
  await page.getByRole('button', { name: '关闭详情' }).click();
  await page.getByRole('button', { name: /A102.*可入住/ }).click();
  const current = page.getByRole('dialog', { name: '合成演练A楼 A102' });
  await expect(current.getByText('床位编号', { exact: true })).toBeVisible();
  release?.();
  await expect(current).toContainText('A102');
  await expect(page.getByRole('dialog', { name: '合成演练A楼 A101' })).toHaveCount(0);
});

test('INV-G：本机无法保留核对记录时，拒绝发出写请求', async ({ page }) => {
  await login(page); await page.goto('/inventory');
  let writes = 0;
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/buildings')) writes++; });
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('hms:inventory:')) throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  await page.getByLabel('新楼栋名称').fill('不得发送的合成楼');
  await page.getByRole('button', { name: '新增楼栋', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('尚未提交');
  expect(writes).toBe(0);
  await page.reload();
  await page.evaluate(() => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key: string) {
      if (key.startsWith('hms:inventory:')) throw new DOMException('Synthetic storage failure', 'SecurityError');
      original.call(this, key);
    };
  });
  const name = `核对记录清理-${test.info().project.name}`;
  const keys: (string | undefined)[] = [];
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/buildings')) keys.push(req.headers()['idempotency-key']); });
  await page.getByLabel('新楼栋名称').fill(name);
  await page.getByRole('button', { name: '新增楼栋', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('服务器已确认保存');
  await expect(page.getByRole('heading', { name: '本机核对记录需处理' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: '用原请求核对' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  expect(keys).toHaveLength(2); expect(keys[1]).toBe(keys[0]);
  await page.getByRole('button', { name: '归档楼栋', exact: true }).click();
  await page.getByRole('button', { name: '确认归档', exact: true }).click();
  await expect(page.getByLabel('管理楼栋').locator('option').filter({ hasText: name })).toHaveCount(0);
});

test('INV-01 INV-02：新增房型与楼层，重复编号拒绝及归档后同号新身份', async ({ page }) => {
  await login(page); await page.goto('/inventory');
  const suffix = test.info().project.name;
  await page.getByLabel('管理楼栋').selectOption(buildingA);
  await page.getByLabel('新楼层名称', { exact: true }).fill(`演练-${suffix}`);
  await page.getByLabel('新楼层顺序').fill('99');
  await page.getByRole('button', { name: '新增楼层', exact: true }).click();
  await expect(page.getByLabel('管理楼层').locator('option:checked')).toHaveText(`演练-${suffix}`);
  const plan = await page.request.get('/api/plan-assets/60000000-0000-4000-8000-000000000001');
  expect(plan.ok()).toBe(true);
  await page.getByLabel('楼层平面图').setInputFiles({ name: '合成平面图.png', mimeType: 'image/png', buffer: await plan.body() });
  await page.getByRole('button', { name: '上传平面图', exact: true }).click();
  await expect(page.getByRole('img', { name: `演练-${suffix}当前平面图` })).toBeVisible();
  await expect(page.getByRole('button', { name: '新增房型', exact: true })).toBeEnabled();
  await page.getByLabel('房型名称', { exact: true }).fill(`演练房型-${suffix}`);
  await page.getByLabel('默认床数').fill('3');
  await page.getByLabel('房型住宿性别').selectOption('FEMALE');
  await page.getByRole('button', { name: '新增房型', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存房型', exact: true })).toBeEnabled();
  await page.getByLabel('房号', { exact: true }).fill(`演练房-${suffix}`);
  await page.getByLabel('房间房型').selectOption({ label: `演练房型-${suffix} · 3 张床` });
  await page.getByRole('button', { name: '新增房间', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存房间', exact: true })).toBeEnabled();
  await expect(page.getByLabel('床位编号')).toHaveCount(3);
  await page.getByLabel('标签', { exact: true }).fill('合成演练、安静');
  await page.getByLabel('门锁编码', { exact: true }).fill('SYNTHETIC-LOCK');
  await page.getByRole('button', { name: '保存房间', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存房间', exact: true })).toBeEnabled();
  const roomId = await page.getByLabel('管理房间').inputValue();
  await page.getByLabel('管理房间').selectOption('');
  await page.getByLabel('房号', { exact: true }).fill(`演练房-${suffix}`);
  await page.getByLabel('房间房型').selectOption({ label: `演练房型-${suffix} · 3 张床` });
  await page.getByRole('button', { name: '新增房间', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('房号');
  await page.getByLabel('管理房间').selectOption(roomId);
  await expect(page.getByLabel('标签', { exact: true })).toHaveValue('合成演练、安静');
  await expect(page.getByLabel('门锁编码', { exact: true })).toHaveValue('SYNTHETIC-LOCK');
  const originalRoom = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${roomId}`)).json()).room;
  await page.getByRole('button', { name: '归档房间', exact: true }).click();
  await expect(page.locator('.confirm-panel')).toContainText('同名或同号新建会生成新的对象编号，不继承旧床位与历史');
  await page.getByRole('button', { name: '确认归档' }).click();
  await expect(page.getByLabel('管理房间').locator(`option[value="${roomId}"]`)).toHaveCount(0);
  const archivedRoom = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${roomId}`)).json()).room;
  expect(archivedRoom).toMatchObject({ id: roomId, archived: true, number: originalRoom.number, beds: originalRoom.beds, lockCode: 'SYNTHETIC-LOCK' });
  await page.getByLabel('房号', { exact: true }).fill(`演练房-${suffix}`);
  await page.getByLabel('房间房型').selectOption({ label: `演练房型-${suffix} · 3 张床` });
  await page.getByRole('button', { name: '新增房间', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存房间', exact: true })).toBeEnabled();
  const replacementId = await page.getByLabel('管理房间').inputValue();
  expect(replacementId).not.toBe(roomId);
  const replacement = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${replacementId}`)).json()).room;
  expect(replacement).toMatchObject({ number: originalRoom.number, archived: false, tags: [], lockCode: null });
  expect(replacement.beds).toHaveLength(3);
  expect(replacement.beds.every((bed) => !originalRoom.beds.some((oldBed) => oldBed.id === bed.id))).toBe(true);
  expect(RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${roomId}`)).json()).room).toEqual(archivedRoom);
  await page.getByLabel('标签', { exact: true }).fill('合成新身份');
  await page.getByRole('button', { name: '保存房间', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存房间', exact: true })).toBeEnabled();
  expect(RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${replacementId}`)).json()).room.tags).toEqual(['合成新身份']);
  await page.getByRole('button', { name: '归档房间', exact: true }).click();
  await page.getByRole('button', { name: '确认归档' }).click();
  await expect(page.getByLabel('管理房间').locator(`option[value="${replacementId}"]`)).toHaveCount(0);
  await page.getByRole('button', { name: '归档楼层', exact: true }).click();
  await page.getByRole('button', { name: '确认归档' }).click();
  await expect(page.getByLabel('管理楼层').locator('option').filter({ hasText: `演练-${suffix}` })).toHaveCount(0);
  await page.getByRole('button', { name: '归档房型', exact: true }).click();
  await page.getByRole('button', { name: '确认归档' }).click();
  await expect(page.getByLabel('管理房型').locator('option').filter({ hasText: `演练房型-${suffix}` })).toHaveCount(0);
});

test('INV-01 INV-G：真实 Excel 校验、提交丢响应同键恢复和重复房号行错误', async ({ page }) => {
  const { createSyntheticInventoryWorkbook } = await import('../../../packages/domain/test/helpers/inventory-workbook.js');
  const number = `导入演练-${test.info().project.name}`;
  const bytes = await createSyntheticInventoryWorkbook([{ buildingName: '合成演练A楼', floorName: '1层', roomTypeName: '合成单人房', number, kind: 'GUEST', bedCount: 2, genderPolicyOverride: null, lockCode: null, tags: ['合成导入'], position: null }]);
  await login(page); await page.goto('/inventory/import');
  const file = { name: '合成导入.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(bytes) };
  await page.getByLabel('Excel 文件').setInputFiles(file);
  await page.getByRole('button', { name: '校验文件' }).click();
  await expect(page.getByRole('cell', { name: number, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '确认导入' })).toBeEnabled();
  const keys: (string | undefined)[] = []; let roomId = '';
  page.on('request', (req) => { if (req.url().endsWith('/commit')) keys.push(req.headers()['idempotency-key']); });
  await page.route('**/api/inventory/imports/*/commit', async (route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'roomIds' in body && Array.isArray(body.roomIds) && typeof body.roomIds[0] === 'string') roomId = body.roomIds[0];
    await route.abort('connectionfailed');
  }, { times: 1 });
  await page.getByRole('button', { name: '确认导入' }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  await page.reload();
  await page.getByRole('button', { name: '用原请求核对' }).click();
  await expect(page.getByRole('status')).toContainText('已导入 1 间房间');
  expect(keys).toHaveLength(2); expect(keys[1]).toBe(keys[0]);
  await page.getByLabel('Excel 文件').setInputFiles(file);
  await page.getByRole('button', { name: '校验文件' }).click();
  await expect(page.getByRole('alert')).toContainText('第 2 行');
  await expect(page.getByRole('alert')).toContainText('房号');
  await expect(page.getByRole('button', { name: '确认导入' })).toHaveCount(0);
  const current = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${roomId}`)).json());
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  const response = await page.request.post(`/api/rooms/${roomId}/archive`, { headers: { Origin: new URL(page.url()).origin, 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() }, data: { expectedVersion: current.room.version } });
  expect(response.ok()).toBe(true);
});

testWithShots('KEY-01：补齐跨楼层的门锁代号后可切换设备模式', async ({ page }, info) => {
  await login(page);
  await page.goto('/inventory');
  const newMode = page.getByLabel('新楼栋房卡模式', { exact: true });
  const newDeviceMode = newMode.locator('option[value="DEVICE"]');
  await expect(newMode).toBeEnabled();
  await expect(newDeviceMode).toHaveJSProperty('disabled', true);
  await expect(page.getByText('先建楼栋、填门锁代号，再切换', { exact: true })).toBeVisible();
  const buildingName = `合成设备试点楼-${info.project.name}`;
  await page.getByLabel('新楼栋名称').fill(buildingName);
  await page.getByRole('button', { name: '新增楼栋', exact: true }).click();
  const buildings = page.getByLabel('管理楼栋');
  await expect(buildings.locator('option:checked')).toHaveText(buildingName);
  const buildingId = await buildings.inputValue();

  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  async function post(path: string, data: object): Promise<unknown> {
    const response = await page.request.post(`/api${path}`, {
      data, headers: { origin: new URL(page.url()).origin, 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() },
    });
    expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
    return response.json();
  }
  const firstFloor = FloorResponseSchema.parse(await post('/floors', { buildingId, name: '1层', sortOrder: 1 })).floor;
  const secondFloor = FloorResponseSchema.parse(await post('/floors', { buildingId, name: '2层', sortOrder: 2 })).floor;
  const { room: seedRoom } = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${roomA101}`)).json());
  const roomInput = { buildingId, kind: 'GUEST', roomTypeId: seedRoom.roomTypeId, tags: [], position: null, genderPolicyOverride: null };
  const firstRoom = RoomResponseSchema.parse(await post('/rooms', { ...roomInput, floorId: firstFloor.id, number: '101', lockCode: 'PILOT-101' })).room;
  const secondRoom = RoomResponseSchema.parse(await post('/rooms', { ...roomInput, floorId: secondFloor.id, number: '201', lockCode: null })).room;

  await page.goto(`/inventory?building=${buildingId}`);
  const floors = page.getByLabel('管理楼层');
  await expect(floors).toHaveValue(firstFloor.id);
  const mode = page.getByLabel('房卡模式', { exact: true });
  const saveBuilding = page.getByRole('button', { name: '保存楼栋', exact: true });
  const roomCheck = page.getByRole('status').filter({ hasText: '未填门锁代号的客房' });
  await expect(mode.locator('option[value="DEVICE"]')).toBeEnabled();
  await mode.selectOption({ label: '设备制卡（试点）' });
  await expect(roomCheck).toContainText('未填门锁代号的客房 1 间（201）');
  await expect(roomCheck).toContainText('暂无启用且在线的桌位覆盖本楼栋。');
  await expect(saveBuilding).toBeDisabled();
  await shot(page, 'inventory-device-mode-before.png', true);

  await floors.selectOption(secondFloor.id);
  await page.getByLabel('管理房间').selectOption(secondRoom.id);
  const lockCode = page.getByLabel('门锁编码', { exact: true });
  await lockCode.fill('PILOT-201');
  const roomSaved = page.waitForResponse(response => response.url().endsWith(`/api/rooms/${secondRoom.id}`) && response.request().method() === 'PUT');
  await page.getByRole('button', { name: '保存房间', exact: true }).click();
  const updatedRoom = RoomResponseSchema.parse(await (await roomSaved).json()).room;
  expect(updatedRoom.lockCode).toBe('PILOT-201');
  await expect(roomCheck).toContainText('未填门锁代号的客房 0 间');
  await expect(roomCheck).toContainText('暂无启用且在线的桌位覆盖本楼栋。');
  await expect(saveBuilding).toBeEnabled();
  await saveBuilding.click();
  const confirmation = page.getByRole('dialog', { name: '确认切换房卡模式' });
  await expect(confirmation).toContainText('切回人工登记时，系统会取消未领取的设备命令。');
  const buildingSaved = page.waitForResponse(response => response.url().endsWith(`/api/buildings/${buildingId}`) && response.request().method() === 'PUT');
  await confirmation.getByRole('button', { name: '确认切换', exact: true }).click();
  const savedBuilding = BuildingResponseSchema.parse(await (await buildingSaved).json()).building;
  expect(savedBuilding.keyMode).toBe('DEVICE');
  await expect(confirmation).toBeHidden();
  await expect(saveBuilding).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  await expect(mode).toHaveValue('DEVICE');
  await shot(page, 'inventory-device-mode-after.png', true);

  await post(`/rooms/${firstRoom.id}/archive`, { expectedVersion: firstRoom.version });
  await post(`/rooms/${secondRoom.id}/archive`, { expectedVersion: updatedRoom.version });
  await post(`/floors/${firstFloor.id}/archive`, { expectedVersion: firstFloor.version });
  await post(`/floors/${secondFloor.id}/archive`, { expectedVersion: secondFloor.version });
  await post(`/buildings/${buildingId}/archive`, { expectedVersion: savedBuilding.version });
});

type PlanRoom = Pick<ReturnType<typeof syntheticFloorPlan>['rooms'][number], 'number' | 'position'>;

async function createPlan(page: Page, layout: { png: Buffer; rooms: PlanRoom[] }) {
  const suffix = crypto.randomUUID().slice(0, 6);
  const building = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', {
    name: '合成云水寮' + suffix, keyMode: 'MANUAL',
  })).building;
  const floor = FloorResponseSchema.parse(await reportWrite(page, '/floors', {
    buildingId: building.id, name: '3 层', sortOrder: 3,
  })).floor;
  const type = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', {
    name: '合成双人房' + suffix, defaultBedCount: 2, genderPolicy: 'MALE', referencePriceCents: null,
  })).roomType;
  await reportWrite(page, '/floors/' + floor.id + '/plan', {
    expectedVersion: floor.version, filename: 'synthetic.png', contentBase64: layout.png.toString('base64'),
  }, 'PUT');
  const rooms = [];
  for (const { number, position } of layout.rooms) {
    rooms.push(RoomResponseSchema.parse(await reportWrite(page, '/rooms', {
      buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number, position,
      genderPolicyOverride: null, tags: [], lockCode: null,
    })).room);
  }
  return { building, floor, rooms };
}

for (const portrait of [true, false]) {
  const name = portrait ? '竖版平面图' : '长走廊十二间窄房';
  testWithShots(`INV-05 ${name}完整显示房号`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 1366, height: 768 });
    await reportLogin(page);
    const rooms = Array.from({ length: portrait ? 8 : 12 }, (_, i) => ({
      number: 'A' + (301 + i),
      position: portrait
        ? { x: 0.06 + i % 2 * 0.54, y: 0.04 + Math.floor(i / 2) * 0.24, width: 0.34, height: 0.18 }
        : { x: 0.03 + i * 0.08, y: 0.2, width: 0.06, height: 0.44 },
    }));
    if (portrait) rooms.push({ number: 'A309', position: { x: 0.06, y: 0.955, width: 0.88, height: 0.03 } });
    const data = await page.evaluate(({ portrait, rooms }) => {
      const canvas = document.createElement('canvas');
      const w = canvas.width = portrait ? 600 : 1200;
      const h = canvas.height = portrait ? 1200 : 600;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fffdf8';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#e2ebe6';
      if (portrait) ctx.fillRect(w * 0.43, 0, w * 0.14, h);
      else ctx.fillRect(0, h * 0.67, w, h * 0.16);
      ctx.strokeStyle = '#657a73';
      ctx.lineWidth = 3;
      for (const { position: p } of rooms) {
        ctx.strokeRect(p.x * w - 6, p.y * h - 6, p.width * w + 12, p.height * h + 12);
      }
      return canvas.toDataURL().split(',')[1]!;
    }, { portrait, rooms });
    const { building, floor } = await createPlan(page, { png: Buffer.from(data, 'base64'), rooms });
    await page.goto(`/rooms?building=${building.id}&floor=${floor.id}`);
    const plan = page.locator('.floor-plan');
    await expect(page.getByTestId('current-floor')).toContainText(building.name);
    await plan.locator('img').evaluate((img: HTMLImageElement) => img.decode());
    const labels = plan.locator('.plan-room strong');
    await expect(labels).toHaveText(rooms.map(room => room.number));
    expect(await plan.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(600);
    await expect(plan.locator('.plan-status:visible')).toHaveCount(portrait ? 8 : 0);
    const clipped = await labels.evaluateAll(nodes => nodes.filter(node => {
      const button = node.parentElement!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      return text.width === 0 || text.height < 12 || text.left < button.left || text.right > button.right
        || text.top < button.top || text.bottom > button.bottom;
    }).map(node => node.textContent));
    expect(clipped).toEqual([]);
    await shot(page, portrait ? 'inventory-portrait.png' : 'inventory-corridor.png', true);
    await plan.getByRole('button', { name: new RegExp(rooms.at(-1)!.number) }).click();
    await expect(page.getByRole('dialog', { name: building.name + ' ' + rooms.at(-1)!.number })).toBeVisible();
  });
}

async function floorScenario(page: Page) {
  const layout = syntheticFloorPlan(['321', '322', '323', '324', '325', '326']);
  const { building, floor, rooms } = await createPlan(page, layout);
  const otherBuilding = await createPlan(page, { png: layout.png, rooms: layout.rooms.slice(0, 1) });
  const date = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
  const expiresOn = date(0);
  const issue = async (recipientName: string, ...ids: string[]) => CardBatchResponseSchema.parse(await reportWrite(page, '/card-batches', {
    recipientName, teamName: '合成研习组', cardCount: 3, expiresOn, purpose: 'GUEST', rooms: ids.map(roomId => ({ roomId })),
  })).batch;
  const roomId = rooms[0]!.id;
  const active = await issue('合成领卡人甲', roomId, otherBuilding.rooms[0]!.id);
  await reportWrite(page, '/card-batches/' + active.id + '/returns', { count: 1, expectedReturnedCount: 0 });
  const other = CardBatchResponseSchema.parse(await reportWrite(page, '/card-batches', {
    recipientName: '合成领卡人丙', cardCount: 3, expiresOn, purpose: 'GUEST',
  })).batch;
  const departed = await issue('合成领卡人乙', rooms[5]!.id);
  const link = departed.rooms[0]!;
  await reportWrite(page, '/card-batches/' + departed.id + '/returns', {
    count: 3, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: { [link.stayId!]: link.stayVersion },
  });
  const tasks = TaskPageSchema.parse(await (await page.request.get('/api/tasks?floorId=' + floor.id)).json());
  const task = tasks.tasks[0]!;
  const started = TaskResponseSchema.parse(await reportWrite(page, '/tasks/' + task.id + '/start', { expectedVersion: task.version }));
  await reportWrite(page, '/tasks/' + task.id + '/assign', {
    expectedVersion: started.task.version, assigneeId: '00000000-0000-4000-8000-000000000003',
  });
  await reportWrite(page, '/rooms/' + rooms[2]!.id + '/closures', {
    expectedVersion: rooms[2]!.version, during: { from: date(0), to: date(2) }, type: 'MAINTENANCE', reason: '合成检修',
  });
  return { building, floor, roomId, otherBuilding, active, other, expiresOn, departureOn: date(1), task };
}

testWithShots('INV-05 LED-03 LED-04 HK-03 电脑平面图、跨栋同号按批收卡后单房离店、清扫负责人和改派', async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await reportLogin(page);
  const { building, floor, roomId, otherBuilding, active, other, expiresOn, departureOn, task } = await floorScenario(page);
  await page.goto('/rooms');
  await page.getByLabel('楼栋', { exact: true }).selectOption(building.id);
  await page.getByLabel('楼层', { exact: true }).selectOption(floor.id);
  await expect(page.getByTestId('current-floor')).toContainText(building.name);
  await page.reload();
  await expect(page.getByLabel('楼层', { exact: true })).toHaveValue(floor.id);
  const plan = page.locator('.floor-plan');
  await expect(plan.locator('button')).toHaveCount(6);
  await plan.locator('img').evaluate((img: HTMLImageElement) => img.decode());
  const occupied = plan.getByRole('button', { name: /321.*已入住/ });
  await expect(occupied).toBeVisible();
  await shot(page, 'inventory-floor.png');
  expect(await plan.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
  for (const label of ['可入住', '已入住', '待清扫', '已停用']) {
    const legend = page.locator('[aria-label="房态图例"]').getByText(label, { exact: true });
    const fill = await legend.evaluate(el => getComputedStyle(el).backgroundColor);
    await expect(plan.getByRole('button', { name: new RegExp(label) }).first()).toHaveCSS('background-color', fill);
  }
  await occupied.click();
  const drawer = page.getByRole('dialog', { name: building.name + ' 321' });
  await expect(drawer).toContainText('床位编号');
  await expect(drawer).toContainText('合成领卡人甲');
  await shot(page, 'inventory-detail.png');
  await expect(drawer).toContainText('合成研习组');
  await expect(drawer).toContainText(`住到 ${expiresOn.slice(5)} 晚（${departureOn.slice(5)} 离店）`);
  await expect(drawer).not.toContainText(/预计离店|房卡到期/);
  const balance = drawer.getByRole('link', { name: /未收 2 张/ });
  await expect(balance).toHaveAttribute('href', new RegExp(active.id));
  const url = await balance.getAttribute('href');
  await balance.click();
  await expect(drawer.getByRole('region', { name: '房卡批次' })).toContainText('已收 1 张');
  await page.goto(url!);
  await expect(drawer.getByRole('region', { name: '房卡批次' })).toContainText(building.name + ' 321');
  await expect(page).not.toHaveURL(/batch=/);
  await drawer.getByRole('button', { name: '关闭详情' }).click();
  await occupied.click();
  await expect(balance).toHaveAttribute('aria-expanded', 'false');
  await drawer.getByRole('button', { name: '关闭详情' }).click();
  await plan.getByRole('button', { name: /326.*待清扫/ }).click();
  const cleaning = page.getByRole('dialog', { name: building.name + ' 326' });
  await expect(cleaning).toContainText('清扫进行中 · 负责人 合成保洁');
  await expect(cleaning).not.toContainText('合成领卡人乙');
  await cleaning.getByRole('button', { name: '关闭详情' }).click();
  await page.getByRole('navigation', { name: '同组导航' }).getByRole('link', { name: '房态', exact: true }).click();
  await expect(page).toHaveURL(/\/rooms$/);
  await selectFloorA(page);
  await page.goBack();
  await expect(balance).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 1024, height: 768 });
  await drawer.getByRole('link', { name: '去收卡' }).click();
  const batchUrl = '/?batch=' + active.id + '&room=' + roomId;
  await expect(page).toHaveURL(batchUrl);
  const ledger = page.getByTestId('card-ledger');
  const batch = ledger.getByTestId('ledger-batch-' + active.id);
  await expect(ledger.getByTestId(/^ledger-batch-/)).toHaveCount(1);
  await expect(batch).toBeVisible();
  const collect = page.getByRole('dialog', { name: '收回房卡' });
  await expect(collect).toContainText('合成领卡人甲 · 未收 2 张');
  const source = building.name + '/321';
  const sibling = otherBuilding.building.name + '/321';
  await expect(collect.getByRole('checkbox', { name: source, exact: true })).toBeChecked();
  await expect(collect.getByRole('checkbox', { name: sibling, exact: true })).not.toBeChecked();
  await shot(page, 'inventory-collect.png');
  await expect.poll(() => ledger.evaluate(element => {
    const headers = [...element.querySelectorAll('.el-table__header thead th:not(.gutter)')];
    const cells = [...element.querySelectorAll('.el-table__row > td')];
    const scroll = element.querySelector('.el-table__body-wrapper .el-scrollbar__wrap');
    return headers.length > 0 && headers.length === cells.length
      && headers.every((header, index) => Math.abs(header.getBoundingClientRect().left - cells[index]!.getBoundingClientRect().left) < 2)
      && scroll !== null && scroll.scrollWidth <= scroll.clientWidth;
  })).toBe(true);
  await collect.locator('.el-drawer__close-btn').click();
  await expect(collect).toBeHidden();
  await expect(page).toHaveURL('/');
  await expect(ledger.locator('#ledger-status-filter select')).toHaveValue('in_use');
  await expect(ledger.getByTestId('ledger-batch-' + other.id)).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/tasks');
  await page.getByLabel('筛选楼栋', { exact: true }).selectOption(building.id);
  await page.getByLabel('筛选楼层', { exact: true }).selectOption(floor.id);
  await expect(page.getByTestId('task-row')).toHaveCount(1);
  await expect(page.locator(`[data-task-id="${task.id}"]`)).toBeVisible();
  await expect(page.getByTestId('task-list')).toHaveAttribute('aria-busy', 'false');
  await shot(page, 'inventory-tasks.png');
  await expect(page.getByTestId('task-row')).toContainText(building.name + ' 326');
  await expect(page.getByTestId('task-list')).not.toContainText('请先联系前台调整');
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/tasks/options', async route => {
    await delayed;
    await route.continue();
  }, { times: 1 });
  await page.getByRole('link', { name: '改派', exact: true }).click();
  await expect(page.getByTestId('task-detail')).not.toContainText('请先联系前台调整');
  const assignee = page.getByLabel('负责员工', { exact: true });
  await expect(assignee.locator('option:checked')).toHaveText('合成保洁');
  release();
  await expect(assignee.locator('option').filter({ hasText: '合成前台' })).toBeAttached();
  await expect(assignee.locator('option:checked')).toHaveText('合成保洁');
  await assignee.selectOption({ label: '合成前台' });
  await page.getByRole('button', { name: '确认分派' }).click();
  await expect(page.getByTestId('task-detail')).toContainText('负责员工：合成前台');

  await test.step('先收齐整批房卡，再从房态只办来源房离店', async () => {
    await page.goto(batchUrl);
    await collect.getByRole('checkbox', { name: '同时办理离店' }).uncheck();
    await collect.getByRole('button', { name: '确认收回', exact: true }).click();
    await expect(page).toHaveURL('/');
    await page.goto(url!);
    await expect(drawer).toContainText('整批已收齐');
    await shot(page, 'inventory-depart-entry.png');
    await drawer.getByRole('link', { name: '办理离店' }).click();
    const depart = page.getByRole('dialog', { name: '离店与注销' });
    await expect(depart.getByRole('checkbox', { name: source, exact: true })).toBeChecked();
    await expect(depart.getByRole('checkbox', { name: sibling, exact: true })).not.toBeChecked();
    await shot(page, 'inventory-depart.png');
    await depart.getByRole('button', { name: '确认离店', exact: true }).click();
    await expect(page).toHaveURL('/');
    await expect(ledger).toContainText('已退房 1 间，已生成清扫任务。');
    await page.goto('/rooms?building=' + building.id + '&floor=' + floor.id + '&room=' + roomId);
    await expect(drawer.getByRole('link', { name: '清扫待处理 · 尚未领取' })).toBeVisible();
    await shot(page, 'inventory-cleaning-handoff.png');
    const tasks = await page.request.get('/api/tasks', { params: { floorId: otherBuilding.floor.id, type: 'CLEANING' } });
    expect(TaskPageSchema.parse(await tasks.json()).tasks).toEqual([]);
    await page.goto(batchUrl);
    await expect(batch).toContainText(sibling + '（在住）');
    await expect(depart).toContainText('来源房间已离店');
    await expect(depart.getByRole('button', { name: '确认离店' })).toHaveCount(0);
  });
});
