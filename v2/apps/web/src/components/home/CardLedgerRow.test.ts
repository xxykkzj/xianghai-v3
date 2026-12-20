import { expect, it } from 'vitest';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { CardBatch } from '@hms/contracts';
import { CardLedgerRow } from './CardLedgerRow';

const id = '00000000-0000-4000-8000-000000000001';
const batch: CardBatch = {
  id, recipientName: '合成领卡人', teamName: '合成部门', headcount: null, cardCount: 5,
  returnedCount: 0, purpose: 'VISITOR', expiresOn: '2026-12-21', remarks: '', cardNumbers: [],
  issuedAt: '2026-12-20T00:00:00Z', issuedBy: id, issuedByName: '合成前台',
  needsReview: false, markedDisabledInLock: false, manualFallback: false, source: 'MANUAL',
  status: 'in_use', rooms: [],
};

it('手机批次显示部门、未收和总数，省略未登记人数', async () => {
  const html = await renderToString(h(CardLedgerRow, { batch, canManage: true, writeBlocked: false }));
  expect(html).toContain('>合成部门</span>');
  expect(html).toContain('未收 5 / 共 5 张');
  expect(html).toContain('>在用</span>');
  expect(html).toMatch(/class="[^"]*ledger-row-collect[^"]*"[\s\S]*?收回/);
  expect(html).not.toContain('未登记');
});

it('有房间时优先显示房间，保留人数及并存的批次标记，逾期日期标红', async () => {
  const overdue: CardBatch = {
    ...batch, headcount: 4, returnedCount: 2, status: 'overdue', needsReview: true, source: 'IMPORT',
    rooms: [{ linkId: id, roomId: id, roomNumber: '301', buildingName: '合成楼', stayId: null, reservationId: null, gender: null }],
  };
  const html = await renderToString(h(CardLedgerRow, { batch: overdue, canManage: false, writeBlocked: true }));
  expect(html).toContain('合成楼/301 · 4 人');
  expect(html).not.toContain('合成部门');
  expect(html).toContain('未收 3 / 共 5 张');
  expect(html).toContain('<time datetime="2026-12-21" class="danger-text">');
  for (const badge of ['逾期', '部分收回', '待核对', '导入']) expect(html).toContain(`>${badge}</span>`);
  expect(html).not.toContain('ledger-row-collect');
});

it('手机批次标注在住和已离店，已离店房间置灰', async () => {
  const linked = { roomNumber: '101', stayId: id, reservationId: id, gender: null };
  const otherId = '00000000-0000-4000-8000-000000000002';
  const rooms = [
    { ...linked, linkId: id, roomId: id, buildingName: '合成东楼', canDepart: false, departed: true },
    { ...linked, linkId: otherId, roomId: otherId, buildingName: '合成西楼', canDepart: true, departed: false },
  ];
  const html = await renderToString(h(CardLedgerRow, { batch: { ...batch, rooms }, canManage: true, writeBlocked: false }));
  expect(html).toContain('<span class="muted">合成东楼/101（已离店）</span>');
  expect(html).toContain('>合成西楼/101（在住）</span>');
});
