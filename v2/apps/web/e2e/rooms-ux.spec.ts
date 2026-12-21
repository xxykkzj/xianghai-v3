import { expect, test, type Page } from '@playwright/test';
import {
  BuildingResponseSchema, CardBatchResponseSchema, FloorResponseSchema, RoomResponseSchema,
  RoomTypeResponseSchema, TaskPageSchema, TaskResponseSchema,
} from '@hms/contracts';
import { syntheticFloorPlan } from '../../../tools/uat-data/src/inventory.js';
import { reportLogin, reportWrite } from './helpers/reports.js';

async function scenario(page: Page) {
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
  const layout = syntheticFloorPlan(['321', '322', '323', '324', '325', '326']);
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
  const date = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
  const expiresOn = date(2);
  const issue = async (roomId: string, recipientName: string) => CardBatchResponseSchema.parse(await reportWrite(page, '/card-batches', {
    recipientName, teamName: '合成研习组', cardCount: 3, expiresOn, purpose: 'GUEST', rooms: [{ roomId }],
  })).batch;
  const active = await issue(rooms[0]!.id, '合成领卡人甲');
  await reportWrite(page, '/card-batches/' + active.id + '/returns', { count: 1, expectedReturnedCount: 0 });
  const departed = await issue(rooms[5]!.id, '合成领卡人乙');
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
    expectedVersion: rooms[2]!.version, during: { from: date(0), to: expiresOn }, type: 'MAINTENANCE', reason: '合成检修',
  });
  return { building, floor, active, expiresOn, task };
}

test('T43 电脑平面图、在住批次、清扫负责人和改派', async ({ page }, info) => {
  test.setTimeout(60000);
  // 基线截图须在改动前的版本运行同一场景，不能用样式覆盖模拟旧页面。
  const before = process.env['T43_SCREENSHOT_PHASE'] === 'before';
  const shot = (name: string) => page.screenshot({
    path: info.outputPath('shots', `t43-${name}-${before ? 'before' : 'after'}.png`), animations: 'disabled',
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  await reportLogin(page);
  const { building, floor, active, expiresOn, task } = await scenario(page);
  await page.goto('/rooms');
  await page.getByLabel('楼栋', { exact: true }).selectOption(building.id);
  await page.getByLabel('楼层', { exact: true }).selectOption(floor.id);
  if (!before) {
    await expect(page.getByTestId('current-floor')).toContainText(building.name);
    await page.reload();
    await expect(page.getByLabel('楼层', { exact: true })).toHaveValue(floor.id);
  }
  const plan = page.locator('.floor-plan');
  await expect(plan.locator('button')).toHaveCount(6);
  await plan.locator('img').evaluate((img: HTMLImageElement) => img.decode());
  const occupied = plan.getByRole('button', { name: /321.*已入住/ });
  await expect(occupied).toBeVisible();
  await shot('floor');
  if (!before) {
    expect(await plan.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
    for (const label of ['可入住', '已入住', '待清扫', '已停用']) {
      const legend = page.locator('[aria-label="房态图例"]').getByText(label, { exact: true });
      const fill = await legend.evaluate(el => getComputedStyle(el).backgroundColor);
      await expect(plan.getByRole('button', { name: new RegExp(label) }).first()).toHaveCSS('background-color', fill);
    }
  }
  await occupied.click();
  const drawer = page.getByRole('dialog', { name: '房间 321' });
  await expect(drawer).toContainText('床位编号');
  await shot('detail');
  if (!before) {
    await expect(drawer).toContainText('合成领卡人甲');
    await expect(drawer).toContainText('合成研习组');
    await expect(drawer).toContainText(expiresOn);
    const balance = drawer.getByRole('link', { name: /未收 2 张/ });
    await expect(balance).toHaveAttribute('href', new RegExp(active.id));
    const url = await balance.getAttribute('href');
    await balance.click();
    await expect(drawer.getByRole('region', { name: '房卡批次' })).toContainText('已收 1 张');
    await page.goto(url!);
    await expect(drawer.getByRole('region', { name: '房卡批次' })).toContainText(building.name + ' 321');
    await drawer.getByRole('button', { name: '关闭详情' }).click();
    await plan.getByRole('button', { name: /326.*待清扫/ }).click();
    const cleaning = page.getByRole('dialog', { name: '房间 326' });
    await expect(cleaning).toContainText('清扫进行中 · 负责人 合成保洁');
    await expect(cleaning).not.toContainText('合成领卡人乙');
  }
  await page.goto('/tasks');
  await page.getByLabel('筛选楼栋', { exact: true }).selectOption(building.id);
  await page.getByLabel('筛选楼层', { exact: true }).selectOption(floor.id);
  await expect(page.getByTestId('task-row')).toHaveCount(1);
  await expect(page.locator(`[data-task-id="${task.id}"]`)).toBeVisible();
  await expect(page.getByTestId('task-list')).toHaveAttribute('aria-busy', 'false');
  await shot('tasks');
  if (before) return;
  await expect(page.getByTestId('task-row')).toContainText(building.name + ' 326');
  await expect(page.getByTestId('task-list')).not.toContainText('请先联系前台调整');
  await page.getByRole('link', { name: '改派', exact: true }).click();
  await expect(page.getByTestId('task-detail')).not.toContainText('请先联系前台调整');
  await page.getByLabel('负责员工', { exact: true }).selectOption({ label: '合成前台' });
  await page.getByRole('button', { name: '确认分派' }).click();
  await expect(page.getByTestId('task-detail')).toContainText('负责员工：合成前台');
});
