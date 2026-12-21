import { expect, test, type Page } from '@playwright/test';
import {
  BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema,
  DraftResponseSchema, ReservationResponseSchema, StayOperationResponseSchema,
  DashboardReportResponseSchema, type ReportDashboardMetric,
} from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';
import { accountMenu } from './helpers/session.js';

test.use({ timezoneId: 'Pacific/Honolulu' });
const metrics: readonly [ReportDashboardMetric, string][] = [
  ['PEOPLE_CURRENT', '当前在住'], ['PEOPLE_PENDING_ARRIVAL', '待到'],
  ['PEOPLE_PENDING_DEPARTURE', '应离未离'], ['PEOPLE_OVERDUE', '逾期未退住宿'],
  ['ROOMS_AVAILABLE', '可用房间'], ['ROOMS_NEEDS_CLEANING', '待清扫房间'],
];
const homeSummary = (page: Page) => page.getByTestId('home-today-statistics').getByTestId('today-summary');
function day(offset = 0) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
}
async function actualPeopleAndUnknownRoom(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const building = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', { name: `合成今日数字楼${suffix}`, keyMode: 'NONE' })).building;
  const floor = FloorResponseSchema.parse(await reportWrite(page, '/floors', { buildingId: building.id, name: '合成今日数字层', sortOrder: 1 })).floor;
  const type = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', { name: `合成今日数字型${suffix}`, defaultBedCount: 2, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
  const results = [];
  for (const count of [2, 0]) {
    const room = RoomResponseSchema.parse(await reportWrite(page, '/rooms', {
      buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST',
      number: count ? '合成今日两位住客' : '合成今日未登记房', bedCount: 2,
      genderPolicyOverride: null, lockCode: null, tags: [], position: null,
    })).room;
    const mode = count ? 'PERSON' : 'ROOM_BLOCK', draftId = crypto.randomUUID();
    const members = Array.from({ length: count }, (_, i) => ({ id: crypto.randomUUID(), personId: null, name: `合成今日住客${i + 1}`, gender: 'MALE', phone: null, document: { action: 'CLEAR' } }));
    const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, {
      expectedVersion: 0, payload: { source: 'FRONT_DESK', mode, during: { from: day(), to: day(1) }, contact: null, referrer: null, remarks: '合成今日数字验收', members },
    }, 'PUT')).draft;
    const order = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', { draftId, draftVersion: draft.version })).reservation;
    const allocated = ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${order.id}/allocation/commit`, {
      expectedVersion: order.version, placements: [{ clientId: crypto.randomUUID(), roomId: room.id, roomVersion: room.version, during: order.during, mode, allocationMode: 'EXCLUSIVE', ...(count ? { memberIds: members.map(member => member.id) } : { gender: 'MALE' }) }],
    })).reservation;
    const stay = allocated.stays[0]!;
    const entered = StayOperationResponseSchema.parse(await reportWrite(page, `/reservations/${order.id}/stays/check-in`, {
      expectedVersion: allocated.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }], occurrence: { kind: 'NOW' },
    })).reservation;
    results.push(entered);
  }
  return results;
}
async function homeSnapshot(page: Page, action: () => Promise<unknown>, expectedDate = day()) {
  const responsePromise = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/reports/dashboard' && url.searchParams.get('date') === expectedDate;
  });
  await action();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const snapshot = DashboardReportResponseSchema.parse(await response.json());
  await expect(homeSummary(page)).toHaveAttribute('aria-busy', 'false');
  return snapshot;
}

test('RPT-01 上海跨日刷新后问候日期与真实统计快照一致，失败和旧迟到响应不推进或覆盖日期', async ({ page }) => {
  const previousDate = day(-1), currentDate = day();
  const dateLabel = (date: string) => new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', weekday: 'long',
  }).format(new Date(`${date}T12:00:00+08:00`));
  const greetingDate = page.getByTestId('home-business-date');
  const summary = homeSummary(page);
  await page.clock.setFixedTime(new Date(`${previousDate}T23:59:50+08:00`));
  const previous = await homeSnapshot(page, () => reportLogin(page), previousDate);
  expect(previous.query.date).toBe(previousDate);
  await expect(greetingDate).toHaveAttribute('data-business-date', previousDate);
  await expect(greetingDate).toContainText(dateLabel(previousDate));
  await expect(summary.getByTestId('today-summary-basis')).toContainText(previousDate);

  await page.clock.setFixedTime(new Date(`${currentDate}T00:00:10+08:00`));
  await page.route('**/api/reports/dashboard?**', route => route.fulfill({
    status: 503, contentType: 'application/json',
    body: JSON.stringify({ code: 'PERSONAL_DATA_UNAVAILABLE', message: '合成跨日统计暂时不可用。', requestId: 'synthetic-midnight-read' }),
  }));
  await summary.getByRole('button', { name: '刷新今日数字', exact: true }).click();
  await expect(summary.getByRole('alert')).toContainText('跨日统计暂时不可用');
  await expect(summary.locator('.kpi-item')).toHaveCount(0);
  await expect(summary.getByTestId('today-summary-basis')).toHaveCount(0);
  await expect(greetingDate).toHaveAttribute('data-business-date', previousDate);
  await expect(greetingDate).toContainText(dateLabel(previousDate));
  await page.unroute('**/api/reports/dashboard?**');
  const current = await homeSnapshot(page, () => summary.getByRole('button', { name: '刷新今日数字', exact: true }).click(), currentDate);
  expect(current.query.date).toBe(currentDate);
  await expect(greetingDate).toHaveAttribute('data-business-date', currentDate);
  await expect(greetingDate).toContainText(dateLabel(currentDate));
  await expect(summary.getByTestId('today-summary-basis')).toContainText(currentDate);

  let received = false, finished = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/reports/dashboard?**', async route => {
    expect(new URL(route.request().url()).searchParams.get('date')).toBe(previousDate);
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    expect(DashboardReportResponseSchema.parse(await response.json()).query.date).toBe(previousDate);
    received = true;
    await held;
    try { await route.fulfill({ response }); } catch { /* The disposed view may have aborted its read. */ }
    finished = true;
  }, { times: 1 });
  try {
    await page.clock.setFixedTime(new Date(`${previousDate}T23:59:50+08:00`));
    await summary.getByRole('button', { name: '刷新今日数字', exact: true }).click();
    await expect.poll(() => received).toBe(true);
    await expect(greetingDate).toHaveAttribute('data-business-date', currentDate);
    await accountMenu(page).click();
    await page.getByRole('link', { name: '我的账号', exact: true }).click();
    await expect(page).toHaveURL(/\/my$/);
    await page.clock.setFixedTime(new Date(`${currentDate}T00:00:10+08:00`));
    const accepted = await homeSnapshot(page, () => page.getByRole('link', { name: '香海禅寺客房工作台', exact: true }).click(), currentDate);
    expect(accepted.query.date).toBe(currentDate);
    release();
    await expect.poll(() => finished).toBe(true);
    await expect(greetingDate).toHaveAttribute('data-business-date', accepted.query.date);
    await expect(greetingDate).toContainText(dateLabel(currentDate));
    await expect(summary.getByTestId('today-summary-basis')).toContainText(currentDate);
    for (const [key, label] of metrics) {
      const value = accepted.metrics[key].value;
      await expect(summary.getByRole('button', { name: `${label}：${value === null ? '未登记' : value}，查看明细`, exact: true }).locator('.kpi-value'))
        .toHaveText(value === null ? '—' : String(value));
    }
  } finally {
    release();
    await page.unroute('**/api/reports/dashboard?**');
  }
});

for (const width of [1440, 390]) {
  test(`RPT-01 INV-J ${width}px 今日六数字来自真实同一快照，未登记保留原因，抽屉键盘返回且读取不写住宿`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await reportLogin(page);
    const orders = await actualPeopleAndUnknownRoom(page);
    const snapshot = await homeSnapshot(page, () => page.goto('/'));
    expect(snapshot.query.date).toBe(day());
    expect(snapshot.temporalBasis).toBe('ACTUAL_NOW');
    const current = snapshot.metrics.PEOPLE_CURRENT;
    expect(current.value).toBeNull(); expect(current.knownValue).toBeGreaterThanOrEqual(2);
    expect(current.unknownCount).toBeGreaterThanOrEqual(1);
    const summary = homeSummary(page);
    expect(await page.getByTestId('home-today-statistics').evaluate(section => {
      const ledger = document.querySelector('[data-testid="card-ledger"]');
      return !!ledger && !!(ledger.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    await expect(summary.locator('.kpi-item')).toHaveCount(6);
    await expect(summary.locator('.kpi-item button')).toHaveCount(0);
    await expect(summary.getByRole('link', { name: '完整统计', exact: true })).toHaveAttribute('href', '/reports');
    await expect(summary.getByTestId('today-summary-basis')).toContainText(day());
    let additionalReads = 0;
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/reports/dashboard') ++additionalReads; });
    for (const [key, label] of metrics) {
      const value = snapshot.metrics[key].value;
      const trigger = summary.getByRole('button', { name: `${label}：${value === null ? '未登记' : value}，查看明细`, exact: true });
      await expect(trigger.locator('.kpi-value')).toHaveText(value === null ? '—' : String(value));
      if (value === null) await expect(trigger.locator('.kpi-value')).toHaveAttribute('aria-label', '未登记');
      if (value === 0) await expect(trigger.locator('.kpi-value')).toHaveCSS('font-weight', '400');
      await trigger.focus(); const scrollBefore = await page.evaluate(() => scrollY); await page.keyboard.press('Enter');
      const drawer = page.getByRole('dialog', { name: `${label} · 明细`, exact: true });
      await expect(drawer).toBeVisible(); await expect(drawer).toHaveCSS('transform', 'none');
      await expect(drawer).toHaveCSS('width', width === 1440 ? '480px' : '390px');
      const details = drawer.getByTestId('report-details'), rows = snapshot.details.filter(row => row.metric === key);
      await expect(details).toContainText(`已知明细合计 ${rows.reduce((sum, row) => sum + (row.amount ?? 0), 0)}`);
      expect(await details.locator('[data-report-key]').evaluateAll(elements => elements.map(element => element.getAttribute('data-report-key')))).toEqual(rows.slice(0, 30).map(row => row.key));
      await expect.poll(() => drawer.evaluate(element => element.contains(document.activeElement))).toBe(true);
      expect(await page.evaluate(() => scrollY)).toBe(scrollBefore);
      await page.keyboard.press('Escape'); await expect(drawer).toBeHidden(); await expect(trigger).toBeFocused();
    }
    expect(additionalReads).toBe(0);
    const unknown = summary.getByTestId('today-unknown-PEOPLE_CURRENT');
    await expect(unknown).toContainText(`已登记 ${current.knownValue} 人`);
    await expect(unknown).toContainText(`${current.unknownCount} 间按房登记，人数未登记`);
    const help = unknown.getByRole('button', { name: '当前在住说明', exact: true });
    await help.focus(); await page.keyboard.press('Enter'); await expect(help).toHaveAttribute('aria-expanded', 'true');
    const descriptionId = await help.getAttribute('aria-describedby'); expect(descriptionId).toBeTruthy();
    for (const reason of current.unknownReasons) await expect(page.locator(`[id="${descriptionId}"]`)).toContainText(reason);
    await page.keyboard.press('Escape'); await expect(help).toHaveAttribute('aria-expanded', 'false'); await expect(help).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const order of orders) {
      const actual = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${order.id}`)).json()).reservation;
      expect(actual.version).toBe(order.version); expect(actual.stays).toEqual(order.stays);
    }
  });
}

test('RPT-01 IAM-04 今日统计读取失败清旧值，403重新核验身份，恢复仍读真实今日快照', async ({ page }) => {
  await reportLogin(page);
  await homeSnapshot(page, () => page.goto('/'));
  const summary = homeSummary(page);
  for (const status of [503, 403]) {
    await page.route('**/api/reports/dashboard?**', route => route.fulfill({
      status, contentType: 'application/json',
      body: JSON.stringify({ code: status === 403 ? 'FORBIDDEN' : 'PERSONAL_DATA_UNAVAILABLE', message: status === 403 ? '请重新核验统计权限。' : '个人资料暂时不可用，请联系管理员。', requestId: 'synthetic-today-read' }),
    }));
    const sessionRead = status === 403 ? page.waitForResponse(response => new URL(response.url()).pathname === '/api/session') : null;
    await summary.getByRole('button', { name: '刷新今日数字', exact: true }).click();
    await expect(summary.getByRole('alert')).toContainText(status === 403 ? '核验统计权限' : '个人资料');
    await expect(summary.locator('.kpi-item')).toHaveCount(0); await expect(summary.getByTestId('today-summary-basis')).toHaveCount(0);
    if (sessionRead) expect((await sessionRead).status()).toBe(200);
    await page.unroute('**/api/reports/dashboard?**');
    const recovered = await homeSnapshot(page, () => summary.getByRole('button', { name: '刷新今日数字', exact: true }).click());
    await expect(summary.locator('.kpi-item')).toHaveCount(6); expect(recovered.query.date).toBe(day());
  }
});
