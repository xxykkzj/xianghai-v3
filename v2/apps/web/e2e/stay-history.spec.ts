import { expect, test, type Page } from '@playwright/test';
import {
  BuildingResponseSchema, FloorResponseSchema, RoomResponseSchema, RoomTypeResponseSchema,
  DraftResponseSchema, ReservationResponseSchema, StayHistoryResponseSchema, StayOperationResponseSchema,
} from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports';
import { shot, testWithShots } from './helpers/shots';

async function historyRoom(page: Page, buildingName: string, roomTypeId: string, number: string) {
  const { building } = BuildingResponseSchema.parse(await reportWrite(page, '/buildings', { name: buildingName, keyMode: 'NONE' }));
  const { floor } = FloorResponseSchema.parse(await reportWrite(page, '/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 }));
  return RoomResponseSchema.parse(await reportWrite(page, '/rooms', {
    buildingId: building.id, floorId: floor.id, roomTypeId, number, kind: 'GUEST',
    genderPolicyOverride: null, lockCode: null, tags: [], position: null,
  })).room;
}

test('LED-05 首页搜索覆盖姓名、无卡房间、同名、同号与仅领卡', async ({ page }) => {
  test.setTimeout(60_000);
  await reportLogin(page);
  const suffix = crypto.randomUUID().slice(0, 8);
  const east = '合成东楼' + suffix, west = '合成西楼' + suffix;
  const number = '0' + Date.now().toString().slice(-7);
  const name = '合成同名客' + suffix, recipient = '合成仅领卡' + suffix;
  const { roomType } = RoomTypeResponseSchema.parse(await reportWrite(page, '/room-types', {
    name: '合成历史房型' + suffix, defaultBedCount: 2, genderPolicy: 'ANY', referencePriceCents: null,
  }));
  const eastRoom = await historyRoom(page, east, roomType.id, number);
  const westRoom = await historyRoom(page, west, roomType.id, number);
  const during = { from: '2025-02-04', to: '2025-02-07' };

  async function seed(room: typeof eastRoom, mode: 'PERSON' | 'ROOM_BLOCK') {
    const draftId = crypto.randomUUID();
    const { draft } = DraftResponseSchema.parse(await reportWrite(page, '/reservation-drafts/' + draftId, {
      expectedVersion: 0, payload: {
        source: 'FRONT_DESK', mode, during, contact: null, referrer: null, remarks: '',
        members: mode === 'ROOM_BLOCK' ? [] : ['13800000001', '13800000002'].map(phone => ({
          id: crypto.randomUUID(), personId: null, name, gender: 'MALE', phone, document: { action: 'CLEAR' },
        })),
      },
    }, 'PUT'));
    const { reservation } = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', { draftId, draftVersion: draft.version }));
    const { reservation: allocated } = ReservationResponseSchema.parse(await reportWrite(page,
      `/reservations/${reservation.id}/allocation/commit`, {
        expectedVersion: reservation.version,
        placements: [{
          clientId: crypto.randomUUID(), mode, roomId: room.id, roomVersion: room.version, during,
          allocationMode: mode === 'ROOM_BLOCK' ? 'EXCLUSIVE' : 'SHARED',
          ...(mode === 'ROOM_BLOCK' ? { gender: 'MALE' } : { memberIds: reservation.members.map(member => member.id) }),
        }],
      }));
    const stay = allocated.stays[0]!;
    return StayOperationResponseSchema.parse(await reportWrite(page, `/reservations/${allocated.id}/stays/check-in`, {
      expectedVersion: allocated.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }],
      occurrence: { kind: 'BACKFILL', occurredAt: '2025-02-04T03:00:00Z', reason: '合成历史验收' },
    }));
  }

  await seed(eastRoom, 'PERSON');
  await seed(westRoom, 'ROOM_BLOCK');
  await reportWrite(page, '/card-batches', { recipientName: recipient, cardCount: 2,
    expiresOn: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), purpose: 'GUEST' });

  await page.goto('/');
  const search = page.getByLabel('搜索姓名或楼栋房号');
  const results = page.getByTestId('stay-history-results');
  const rows = results.locator('[data-history-id]');

  await test.step('输入部分姓名自动显示实际入住', async () => {
    await search.focus();
    await search.fill(name.slice(0, -1));
    await expect(rows).toHaveCount(2);
    await expect(results).toContainText(name);
    await expect(results).toContainText('实际入住');
  });
  await test.step('重名可按客档分开查看', async () => {
    await expect(results).toContainText('138****0001');
    await expect(results).toContainText('138****0002');
    await page.getByRole('button', { name: name + ' · 138****0002', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(results).toContainText('138****0002');
    await expect(results).not.toContainText('138****0001');
  });
  await test.step('按房查到无卡无登记住宿', async () => {
    await search.fill(west + number);
    await expect(rows).toHaveCount(1);
    await expect(results).toContainText(west + ' ' + number);
    await expect(results).toContainText('未登记');
    await expect(results).toContainText('实际入住');
  });
  await test.step('同号分楼栋且保留前导零', async () => {
    await search.fill(number);
    await expect(rows).toHaveCount(3);
    await page.getByRole('button', { name: east + ' ' + number, exact: true }).click();
    await expect(rows).toHaveCount(2);
    await expect(results).not.toContainText(west);
  });
  await test.step('仅领卡无实际时间，查询词不进入 URL 或持久存储', async () => {
    await search.fill(recipient);
    await expect(rows).toHaveCount(1);
    await expect(results).toContainText('仅领卡');
    await results.getByRole('button', { name: '查看详情' }).click();
    const drawer = page.getByRole('dialog', { name: '入住历史详情' });
    await expect(drawer).toContainText('仅领卡，实际住客未登记');
    await expect(drawer.locator('dt', { hasText: '实际到店' }).locator('xpath=following-sibling::dd[1]')).toHaveText('—');
    await expect(drawer.locator('dt', { hasText: '实际离店' }).locator('xpath=following-sibling::dd[1]')).toHaveText('—');
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    for (const term of [recipient, name.slice(0, -1), number]) {
      expect(page.url()).not.toContain(term);
      expect(stored).not.toContain(term);
    }
  });
});

const repeatGuest = {
  id: '00000000-0000-4000-8000-000000000001', name: '合成回访住客', maskedPhone: '138****0001', maskedDocument: null,
};
const repeatRoom = {
  id: '00000000-0000-4000-8000-000000000002', building: '合成东区接待中心住宿综合楼前台客房部', number: '0201',
};
const repeatStay = {
  kind: 'stay', person: repeatGuest, room: repeatRoom, stay: null, reservation: null, move: null, batch: null, cards: [],
};
const historyBatch = {
  id: '00000000-0000-4000-8000-000000000003', recipientName: '合成代领人', teamName: null, cardCount: 1,
  returnedCount: 0, issuedAt: '2026-01-07T15:40:00Z', expiresOn: '2026-01-12', status: 'in_use',
  needsReview: false, markedDisabledInLock: false, cardNumbers: [],
};
const repeatHistory = StayHistoryResponseSchema.parse({
  recognized: 'person', people: [repeatGuest], rooms: [], counts: { stay: 2, card_only: 1, other: 0 }, nextCursor: null,
  items: [
    {
      ...repeatStay, id: 'stay:in-house', status: 'IN_HOUSE', batch: historyBatch,
      actualCheckInAt: '2026-01-07T16:05:00Z', actualCheckOutAt: null,
    },
    {
      ...repeatStay, id: 'stay:checked-out', status: 'CHECKED_OUT',
      actualCheckInAt: '2026-01-02T16:20:00Z', actualCheckOutAt: '2026-01-05T16:45:00Z',
    },
    {
      ...repeatStay, id: 'card:only', kind: 'card_only', status: 'returned', person: null, room: null,
      actualCheckInAt: null, actualCheckOutAt: null,
      batch: {
        ...historyBatch, id: '00000000-0000-4000-8000-000000000004', recipientName: repeatGuest.name,
        issuedAt: '2025-12-31T16:10:00Z', expiresOn: '2026-01-02', returnedCount: 1, status: 'returned',
      },
    },
  ],
});

testWithShots('LED-05 360px 历史截图与回访日期状态', async ({ page }) => {
  await reportLogin(page);
  await page.setViewportSize({ width: 360, height: 900 });
  await page.route('**/api/people/stay-history/search', route => route.fulfill({ json: repeatHistory }));
  await page.goto('/history');
  await page.getByLabel('搜索姓名或楼栋房号').fill(repeatGuest.name);
  const results = page.getByTestId('stay-history-results');
  await expect(results.locator('[data-history-id]')).toHaveCount(3);
  await shot(page, 'stay-history-360.png');

  const inHouse = results.locator('[data-history-id="stay:in-house"]');
  const checkedOut = results.locator('[data-history-id="stay:checked-out"]');
  const cardOnly = results.locator('[data-history-id="card:only"]');
  const issuedAt = cardOnly.getByText(/领卡\s+2026.01.01.*00:10/u);

  await expect(inHouse.getByText('在住', { exact: true })).toBeVisible();
  await expect(inHouse.getByText(/入住\s+2026.01.08.*00:05/u)).toBeVisible();
  await expect(inHouse.getByText(/住客 合成回访住客.*138\*{4}0001/u)).toBeVisible();
  await expect(inHouse.getByText('领卡人 合成代领人', { exact: true })).toBeVisible();
  await expect(checkedOut.getByText('已离店', { exact: true })).toBeVisible();
  await expect(checkedOut.getByText(/入住\s+2026.01.03.*00:20/u)).toBeVisible();
  await expect(checkedOut.getByText(/离店\s+2026.01.06.*00:45/u)).toBeVisible();
  await expect(cardOnly.getByText('仅领卡', { exact: true })).toBeVisible();
  await expect(cardOnly.getByText('已收齐', { exact: true })).toBeVisible();
  await expect(issuedAt).toBeVisible();
  await expect(cardOnly.getByText(/(?:入住|离店)\s+2026/u)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await expect.poll(() => results.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

  const mobileNav = page.getByRole('navigation', { name: '手机导航', exact: true });
  await expect(mobileNav).toBeVisible();
  await cardOnly.evaluate(row => row.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(issuedAt).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const [time, nav] = await Promise.all([issuedAt.boundingBox(), mobileNav.boundingBox()]);
    return time && nav ? time.y + time.height - nav.y : Infinity;
  }, { message: '末笔领卡时间应完整显示在手机导航上方' }).toBeLessThanOrEqual(0);
  await shot(page, 'stay-history-360-last-row.png');

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(inHouse.getByText('在住', { exact: true })).toBeVisible();
  const roomNumber = inHouse.getByText(repeatRoom.number, { exact: true });
  await expect(roomNumber).toBeVisible();
  await expect.poll(() => roomNumber.evaluate(number => {
    const cell = number.closest('td');
    if (!cell) return false;
    const bounds = number.getBoundingClientRect(), roomCell = cell.getBoundingClientRect();
    return bounds.left >= roomCell.left && bounds.right <= roomCell.right;
  })).toBe(true);
});
