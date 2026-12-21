import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  ApprovalsResponseSchema, BlacklistMutationResponseSchema, BuildingResponseSchema,
  DraftResponseSchema, FloorResponseSchema, KeyCardsResponseSchema,
  NotificationsResponseSchema, PersonWriteResponseSchema, PrintedCardNumberSchema, ReservationResponseSchema, ReservationsResponseSchema,
  RoomResponseSchema, RoomTypeResponseSchema, StaffListResponseSchema,
  StayOperationResponseSchema, TaskPageSchema, TaskResponseSchema, auditPageSchema,
} from '@hms/contracts';
import { syntheticPrintedCardNumber } from './card-fixtures.js';
import { expectTableHeaderContrast } from './helpers/contrast.js';
import { reportLogin, reportWrite } from './helpers/reports.js';
import { logout } from './helpers/session.js';

async function prepareLists(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const building = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', {
    name: `合成表格验收楼${suffix}`, keyMode: 'MANUAL',
  })).building;
  const floor = FloorResponseSchema.parse(await reportWrite(page, '/floors', {
    buildingId: building.id, name: '合成表格层', sortOrder: 1,
  })).floor;
  const roomType = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', {
    name: `合成表格房型${suffix}`, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null,
  })).roomType;
  const room = RoomResponseSchema.parse(await reportWrite(page, '/rooms', {
    buildingId: building.id, floorId: floor.id, roomTypeId: roomType.id, kind: 'GUEST',
    number: '表格一号', bedCount: 1, genderPolicyOverride: null, lockCode: null, tags: [], position: null,
  })).room;
  TaskResponseSchema.parse(await reportWrite(page, '/tasks', {
    roomId: room.id, expectedRoomVersion: room.version, type: 'MAINTENANCE',
    description: '合成表格验收隔离日期',
    closure: { during: { from: '2099-11-01', to: '2099-11-03' }, reason: '保留原两房验收事实' },
  }));
  const people: string[] = [];
  const reservations: ReturnType<typeof ReservationResponseSchema.parse>['reservation'][] = [];
  const today = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
  const from = new Date(today.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(today.getTime() + 4 * 86_400_000).toISOString().slice(0, 10);
  for (let index = 0; index < 15; index++) {
    const name = `合成表格客${suffix}第${index + 1}位`;
    const person = PersonWriteResponseSchema.parse(await reportWrite(page, '/people', {
      name, gender: 'MALE', phone: index === 0 ? '13900001111' : null,
      document: null, preferences: [], remarks: '合成列表密度验收',
    }));
    people.push(person.personId);
    BlacklistMutationResponseSchema.parse(await reportWrite(page, '/blacklist-entries', {
      name: `合成表格核对${suffix}第${index + 1}位`, dharmaName: null,
      phone: null, reason: '合成列表密度验收', document: { action: 'CLEAR' },
    }));
    const draftId = crypto.randomUUID();
    const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, {
      expectedVersion: 0,
      payload: {
        source: 'FRONT_DESK', mode: 'PERSON', during: { from, to }, contact: null, referrer: null,
        remarks: '合成列表密度验收', members: [{ id: crypto.randomUUID(), personId: person.personId,
          name, gender: 'MALE', phone: index === 0 ? '13900001111' : null, document: { action: 'CLEAR' } }],
      },
    }, 'PUT')).draft;
    reservations.push(ReservationResponseSchema.parse(await reportWrite(page, '/reservations', {
      draftId, draftVersion: draft.version,
    })).reservation);
    const current = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${room.id}`)).json()).room;
    TaskResponseSchema.parse(await reportWrite(page, '/tasks', {
      roomId: room.id, expectedRoomVersion: current.version, type: 'INSPECTION',
      description: `合成第${index + 1}条巡房`, closure: null,
    }));
  }
  const personId = people[0]!;
  for (let index = 0; index < 16; index++) expect((await page.request.get(`/api/people/${personId}`)).ok()).toBe(true);
  expect(auditPageSchema.parse(await (await page.request.get(`/api/audit/person/${personId}`)).json()).events.length).toBeGreaterThanOrEqual(15);
  expect(TaskPageSchema.parse(await (await page.request.get('/api/tasks')).json()).tasks.length).toBeGreaterThanOrEqual(15);
  expect(ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?limit=100')).json()).approvals.length).toBeGreaterThanOrEqual(15);
  expect(NotificationsResponseSchema.parse(await (await page.request.get('/api/notifications?limit=100')).json()).notifications.length).toBeGreaterThanOrEqual(15);
  return { personId, roomId: room.id, reservation: reservations[0]!, ordinaryIds: reservations.slice(0, 13).map(row => row.id) };
}

async function prepareScopedCards(page: Page, { roomId, reservation }: Awaited<ReturnType<typeof prepareLists>>) {
  const { from, to } = reservation.during;
  const current = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${roomId}`)).json()).room;
  const allocated = ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${reservation.id}/allocation/commit`, {
    expectedVersion: reservation.version,
    placements: [{ clientId: crypto.randomUUID(), roomId, roomVersion: current.version,
      during: reservation.during, allocationMode: 'SHARED', mode: 'PERSON', memberIds: [reservation.members[0]!.id] }],
  })).reservation;
  const stay = allocated.stays[0]!;
  const cards = Array.from({ length: 15 }, (_, index) => ({
    printedCardNumber: syntheticPrintedCardNumber(test.info(), 1000 + index), issueKind: 'NEW',
    validFrom: `${from}T00:00:00+08:00`, validUntil: `${to}T12:00:00+08:00`,
    confirmedPrepared: true, replacesCardId: null,
  }));
  StayOperationResponseSchema.parse(await reportWrite(page, `/reservations/${allocated.id}/stays/${stay.id}/manual-cards`, {
    expectedVersion: allocated.version, expectedStayVersion: stay.version, cards, occurrence: { kind: 'NOW' },
  }));
  const savedCards = KeyCardsResponseSchema.parse(await (await page.request.get(`/api/key-cards?stayId=${stay.id}`)).json());
  expect(savedCards.cards.map(card => card.printedCardNumber).sort()).toEqual(cards.map(card => PrintedCardNumberSchema.parse(card.printedCardNumber)).sort());
  return stay.id;
}

const approvalMobileColumns = ['审批单', '处理状态', '登记进度', '人工处理'];

async function checkTable(page: Page, path: string, mobile: boolean, minimum: number) {
  const scopedStay = new URL(path, 'http://127.0.0.1').searchParams.get('stay');
  const scopedCards = path.startsWith('/key-cards?') && scopedStay ? page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/key-cards' && url.searchParams.get('stayId') === scopedStay && !url.searchParams.has('pendingReturn');
  }) : null;
  await page.goto(path);
  const table = page.locator('.data-table');
  const rows = table.locator('.el-table__body-wrapper tr.el-table__row');
  await expect(table).toBeVisible();
  if (scopedCards) {
    await expect(page.getByRole('checkbox', { name: '只看待收回', exact: true })).not.toBeChecked();
    const response = await scopedCards;
    expect(response.ok()).toBe(true);
    const cards = KeyCardsResponseSchema.parse(await response.json()).cards;
    expect(cards.length).toBeGreaterThanOrEqual(minimum);
    expect(cards.every(card => card.stayId === scopedStay)).toBe(true);
  }
  await expect.poll(() => rows.count(), `${path}: real rendered records`).toBeGreaterThanOrEqual(minimum);
  await expect(table).toHaveAttribute('aria-busy', 'false');
  if (!mobile) {
    expect(await page.evaluate(() => scrollY), `${path}: initial viewport, without scrolling`).toBe(0);
    const fifteenth = await rows.nth(14).boundingBox();
    expect(fifteenth, `${path}: fifteenth actual row`).not.toBeNull();
    expect.soft(fifteenth!.y + fifteenth!.height, `${path}: 15 rows in 900px desktop viewport`).toBeLessThanOrEqual(900);
    if (path === '/approvals') {
      await expect(table.locator('.el-table__header-wrapper th:not(.data-table-native-expand) .cell'))
        .toHaveText([...approvalMobileColumns, '问题', '操作', '详情']);
    }
    await expectTableHeaderContrast(table);
  } else {
    const first = rows.first();
    const primary = first.locator(':scope > td.data-table-primary');
    await expect(primary).toHaveCount(path === '/approvals' ? approvalMobileColumns.length : 3);
    if (path === '/approvals') await expect(primary.locator('.data-table-mobile-label')).toHaveText(approvalMobileColumns);
    for (const cell of await primary.all()) {
      await expect(cell).toBeVisible();
      await expect(cell.locator('.data-table-mobile-label')).toBeVisible();
    }
    for (const cell of await first.locator(':scope > td.data-table-secondary').all()) await expect(cell).toBeHidden();
    const firstBox = await first.boundingBox(), secondBox = await rows.nth(1).boundingBox();
    expect(firstBox).not.toBeNull(); expect(secondBox).not.toBeNull();
    expect(firstBox!.x).toBe(secondBox!.x);
    expect(secondBox!.y).toBeGreaterThanOrEqual(firstBox!.y + firstBox!.height);
    const toggle = first.getByRole('button', { name: /^(展开|收起)$/ });
    await toggle.focus(); await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const detailId = await toggle.getAttribute('aria-controls');
    expect(detailId).toBeTruthy();
    const detail = page.locator(`[id="${detailId}"]`);
    await expect(detail).toBeVisible();
    await toggle.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(detail).toBeHidden(); await expect(toggle).toBeFocused();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${path}: no viewport overflow`).toBe(true);
}

let fixture: Awaited<ReturnType<typeof prepareLists>>;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(60_000);
  const page = await browser.newPage();
  try {
    await reportLogin(page);
    fixture = await prepareLists(page);
  } finally {
    await page.close();
  }
});

test('IAM-02 PPL-01 三岗位九列表首屏、手机展开与脱敏搜索', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await reportLogin(page);
  const stayId = await prepareScopedCards(page, fixture);
  const liveStaff = StaffListResponseSchema.parse(await (await page.request.get('/api/staff')).json());
  const layoutStaff = StaffListResponseSchema.parse({ staff: Array.from({ length: 15 }, (_, index) => ({
    id: index < liveStaff.staff.length ? liveStaff.staff[index]!.id : `synthetic-layout-staff-${index}`,
    name: index < liveStaff.staff.length ? liveStaff.staff[index]!.name : `合成布局员工${index + 1}`,
    enabled: true, roles: ['HOUSEKEEPING'],
  })) });
  let layoutWrites = 0;
  const staffRoute = '**/api/staff';
  for (const role of [
    { name: '合成管理员', slug: 'admin', pages: ['/blacklists', '/notifications', '/staff', `/audit/person/${fixture.personId}`] },
    { name: '合成前台', slug: 'front', pages: ['/reservations', '/people', '/approvals', `/key-cards?stay=${stayId}`] },
    { name: '合成保洁', slug: 'housekeeping', pages: ['/tasks'] },
  ]) {
    if (role.slug !== 'admin') { await logout(page); await reportLogin(page, role.name); }
    for (const size of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const path of role.pages) await test.step(`${role.slug} ${size.name} ${path.split('?')[0]}`, async () => {
        if (path === '/staff') await page.route(staffRoute, async route => {
          if (route.request().method() !== 'GET') { layoutWrites++; await route.continue(); return; }
          await route.fulfill({ json: layoutStaff });
        });
        await checkTable(page, path, size.name === 'mobile', 15);
        if (path === '/people') {
          await page.getByLabel('搜索姓名或联系电话', { exact: true }).fill('13900001111');
          await page.getByRole('button', { name: '查询客档', exact: true }).click();
          const ownPerson = page.locator(`[data-person-id="${fixture.personId}"]`);
          await expect(ownPerson).toBeVisible();
          await expect(ownPerson).not.toContainText('13900001111');
          await expect(ownPerson).toContainText('139****1111');
          expect(new URL(page.url()).pathname).toBe('/people');
          expect(new URL(page.url()).search).toBe('');
        }
        if (path === '/staff') { await page.unroute(staffRoute); expect(layoutWrites).toBe(0); }
      });
    }
  }
});

const warning = '来源审批已撤销或终止 · 请核对';
type ReservationRow = ReturnType<typeof ReservationsResponseSchema.parse>['reservations'][number];

async function readReservations(page: Page) {
  const rows: ReservationRow[] = [];
  let after: string | null = null;
  do {
    const response = await page.request.get(`/api/reservations${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    expect(response.ok()).toBe(true);
    const result = ReservationsResponseSchema.parse(await response.json());
    rows.push(...result.reservations);
    after = result.nextCursor;
  } while (after);
  return rows;
}

async function prepareRows(page: Page) {
  const existing = await readReservations(page);
  const revoked = ['chromium', 'msedge'].map(browser => {
    const matches = existing.filter(row => row.approval?.instanceReference === `synthetic-e2e-${browser}-revoked`);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.approval?.sourceState).toBe('REVOKED');
    expect(matches[0]!.status).toBe('ACTIVE');
    return matches[0]!;
  });
  const { ordinaryIds } = fixture;
  const selectedIds = [revoked[0]!.id, ordinaryIds[0]!, revoked[1]!.id, ...ordinaryIds.slice(1)];
  const reservations = selectedIds.map(id => {
    const matches = existing.filter(row => row.id === id);
    expect(matches).toHaveLength(1);
    return matches[0]!;
  });
  const layout = ReservationsResponseSchema.parse({ reservations, nextCursor: null });
  expect(layout.reservations).toHaveLength(15);
  expect(new Set(layout.reservations.map(row => row.id)).size).toBe(15);
  await page.route('**/api/reservations', async route => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    await route.fulfill({ status: 200, json: layout });
  });
  return revoked;
}

async function expectTextFitsCell(text: Locator) {
  await expect(text).toHaveText(warning);
  await expect(text).toBeVisible();
  const measurements = await text.evaluate(element => {
    const cell = element.closest('td');
    if (!cell) throw new Error('Warning must belong to a real table cell');
    const textRects: { left: number; top: number; right: number; bottom: number }[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) textRects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      }
      node = walker.nextNode();
    }
    const bounds: { left: number; top: number; right: number; bottom: number; clipX: boolean; clipY: boolean }[] = [];
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const rect = ancestor.getBoundingClientRect();
      const style = getComputedStyle(ancestor);
      bounds.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
        clipX: ancestor === element || ancestor === cell || /hidden|clip|scroll|auto/.test(style.overflowX),
        clipY: ancestor === element || ancestor === cell || /hidden|clip|scroll|auto/.test(style.overflowY) });
      if (ancestor === cell) break;
    }
    return { textRects, bounds };
  });
  expect(measurements.textRects.length).toBeGreaterThan(0);
  for (const rect of measurements.textRects) {
    for (const bound of measurements.bounds) {
      if (bound.clipX) {
        expect(rect.left).toBeGreaterThanOrEqual(bound.left - 1);
        expect(rect.right).toBeLessThanOrEqual(bound.right + 1);
      }
      if (bound.clipY) {
        expect(rect.top).toBeGreaterThanOrEqual(bound.top - 1);
        expect(rect.bottom).toBeLessThanOrEqual(bound.bottom + 1);
      }
    }
  }
}

test('APR-07：两条真实撤销来源完整可见，15行首屏及手机完整警告保留', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await reportLogin(page, '合成前台');
  const revoked = await prepareRows(page);
  await page.goto('/reservations');
  const table = page.getByTestId('reservations-table');
  const rows = table.getByTestId('reservation-row');
  await expect(rows).toHaveCount(15);
  await expect(table).toHaveAttribute('aria-busy', 'false');
  expect(await page.evaluate(() => scrollY)).toBe(0);
  for (const row of revoked) {
    await expectTextFitsCell(table.locator(`[data-reservation-id="${row.id}"]`).getByText(warning, { exact: true }));
  }
  const fifteenth = await rows.nth(14).boundingBox();
  expect(fifteenth).not.toBeNull();
  expect(fifteenth!.y + fifteenth!.height, '15 actual records including two revoked warnings fit the 900px desktop viewport').toBeLessThanOrEqual(900);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const reservation of revoked) {
    const row = page.locator(`[data-reservation-id="${reservation.id}"]`);
    await expect(row.locator('td.data-table-primary .data-table-mobile-label')).toHaveText(['订单短号', '联系人或团队', '日期']);
    for (const cell of await row.locator('td.data-table-secondary').all()) await expect(cell).toBeHidden();
    const toggle = row.getByRole('button', { name: /^(?:展开|收起)$/u });
    await toggle.focus();
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const detailId = await toggle.getAttribute('aria-controls');
    expect(detailId).not.toBeNull();
    const detail = page.locator(`[id="${detailId}"]`);
    await expect(detail).toBeVisible();
    await expect(detail).toContainText(`完整订单号：${reservation.reference}`);
    await expectTextFitsCell(detail.getByText(warning, { exact: true }));
    await toggle.press('Escape');
    await expect(detail).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(row.getByRole('link', { name: '查看订单 →', exact: true })).toHaveAttribute('href', `/reservations/${reservation.id}`);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const detail = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${revoked[0]!.id}`)).json()).reservation;
  expect(detail.status).toBe('ACTIVE');
  expect(detail.approval?.sourceState).toBe('REVOKED');
  await page.goto(`/reservations/${detail.id}`);
  await expect(page.getByTestId('reservation-approval')).toContainText('来源审批已撤销或终止');
});
