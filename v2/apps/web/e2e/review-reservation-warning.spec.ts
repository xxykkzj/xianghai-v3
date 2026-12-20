import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DraftResponseSchema, ReservationResponseSchema, ReservationsResponseSchema } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';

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
  const ordinaryIds: string[] = [];
  const suffix = crypto.randomUUID().slice(0, 8);
  for (let index = 0; index < 13; index++) {
    const draftId = crypto.randomUUID();
    const draft = DraftResponseSchema.parse(await reportWrite(page, `/reservation-drafts/${draftId}`, {
      expectedVersion: 0,
      payload: {
        source: 'FRONT_DESK', mode: 'PERSON', during: { from: '2098-10-01', to: '2098-10-03' },
        contact: { name: `合成提醒核对${suffix}`, phone: null }, referrer: null,
        remarks: '合成撤销提醒密度回归',
        members: [{ id: crypto.randomUUID(), personId: null, name: `合成提醒客${suffix}第${index + 1}位`,
          gender: 'MALE', phone: null, document: { action: 'CLEAR' } }],
      },
    }, 'PUT')).draft;
    const reservation = ReservationResponseSchema.parse(await reportWrite(page, '/reservations', {
      draftId, draftVersion: draft.version,
    })).reservation;
    expect(reservation.approval).toBeNull();
    ordinaryIds.push(reservation.id);
  }
  const saved = await readReservations(page);
  const selectedIds = [revoked[0]!.id, ordinaryIds[0]!, revoked[1]!.id, ...ordinaryIds.slice(1)];
  const reservations = selectedIds.map(id => {
    const matches = saved.filter(row => row.id === id);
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

async function screenshot(page: Page, name: string) {
  const directory = process.env['HMS029_SCREENSHOT_DIR'];
  if (!directory || test.info().project.name !== 'chromium') return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `review-r2-${name}.png`), fullPage: true });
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
  await screenshot(page, 'desktop-reservations');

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
    await screenshot(page, `mobile-${reservation.approval!.instanceReference}`);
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
