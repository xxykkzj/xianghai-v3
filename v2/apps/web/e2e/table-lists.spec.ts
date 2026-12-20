import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  ApprovalsResponseSchema, BlacklistMutationResponseSchema, BuildingResponseSchema,
  DraftResponseSchema, FloorResponseSchema, KeyCardsResponseSchema,
  NotificationsResponseSchema, PersonWriteResponseSchema, PrintedCardNumberSchema, ReservationResponseSchema,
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
  const reservation = reservations[0]!;
  const current = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${room.id}`)).json()).room;
  const allocated = ReservationResponseSchema.parse(await reportWrite(page, `/reservations/${reservation.id}/allocation/commit`, {
    expectedVersion: reservation.version,
    placements: [{ clientId: crypto.randomUUID(), roomId: room.id, roomVersion: current.version,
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
  const personId = people[0]!;
  for (let index = 0; index < 16; index++) expect((await page.request.get(`/api/people/${personId}`)).ok()).toBe(true);
  expect(auditPageSchema.parse(await (await page.request.get(`/api/audit/person/${personId}`)).json()).events.length).toBeGreaterThanOrEqual(15);
  expect(TaskPageSchema.parse(await (await page.request.get('/api/tasks')).json()).tasks.length).toBeGreaterThanOrEqual(15);
  expect(ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?limit=100')).json()).approvals.length).toBeGreaterThanOrEqual(15);
  expect(NotificationsResponseSchema.parse(await (await page.request.get('/api/notifications?limit=100')).json()).notifications.length).toBeGreaterThanOrEqual(15);
  return { personId, stayId: stay.id };
}

async function screenshot(page: Page, name: string) {
  const directory = process.env['HMS029_SCREENSHOT_DIR'];
  if (!directory || test.info().project.name !== 'chromium') return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true, animations: 'disabled' });
}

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
    const measurements = await rows.nth(14).evaluate(row => Array.from(row.querySelectorAll('td, .cell, .data-table-value, button, .status-badge, .el-checkbox')).map(element => {
      const box = element.getBoundingClientRect(), style = getComputedStyle(element);
      return { tag: element.tagName, className: element.className, x: box.x, y: box.y, height: box.height,
        display: style.display, lineHeight: style.lineHeight, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
        marginTop: style.marginTop, marginBottom: style.marginBottom, verticalAlign: style.verticalAlign };
    }));
    await test.info().attach(`geometry-${path.split('/')[1]!.split('?')[0]}-${test.info().attachments.length}`, {
      body: Buffer.from(JSON.stringify({ path: path.split('?')[0], fifteenth, measurements }, null, 2)), contentType: 'application/json',
    });
    expect.soft(fifteenth!.y + fifteenth!.height, `${path}: 15 rows in 900px desktop viewport`).toBeLessThanOrEqual(900);
    await expectTableHeaderContrast(table);
  } else {
    const first = rows.first();
    const primary = first.locator(':scope > td.data-table-primary');
    await expect(primary).toHaveCount(3);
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

test('九列表实际15行首屏、手机三字段单列与三岗位浏览器截图', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await reportLogin(page);
  const fixture = await prepareLists(page);
  const liveStaff = StaffListResponseSchema.parse(await (await page.request.get('/api/staff')).json());
  const layoutStaff = StaffListResponseSchema.parse({ staff: Array.from({ length: 15 }, (_, index) => ({
    id: index < liveStaff.staff.length ? liveStaff.staff[index]!.id : `synthetic-layout-staff-${index}`,
    name: index < liveStaff.staff.length ? liveStaff.staff[index]!.name : `合成布局员工${index + 1}`,
    enabled: true, roles: ['HOUSEKEEPING'],
  })) });
  let layoutWrites = 0;
  const staffRoute = '**/api/staff';
  const adminPages = ['/reservations', '/people', '/blacklists', '/approvals', '/notifications',
    '/staff', `/key-cards?stay=${fixture.stayId}`, '/tasks', `/audit/person/${fixture.personId}`];
  const frontPages = ['/reservations', '/people', '/approvals', `/key-cards?stay=${fixture.stayId}`, '/tasks'];
  for (const role of [
    { name: '合成管理员', slug: 'admin', pages: adminPages },
    { name: '合成前台', slug: 'front', pages: frontPages },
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
        await screenshot(page, `${role.slug}-${size.name}-${path.split('/')[1]!.split('?')[0]}`);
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
