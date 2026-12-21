import { expect, it } from 'vitest';
import { batchBadges, headcountLabel, initialDepartureLinks, remainingCards } from './status';

it('LED-04 台账预选整批，房态只按房间 ID 预选在住的房间，失效链接不回退整批', () => {
  const east = { roomId: 'east', linkId: 'a', stayId: 's1', canDepart: true };
  const west = { roomId: 'west', linkId: 'b', stayId: 's2', canDepart: true };
  expect(initialDepartureLinks([east, west], undefined)).toEqual(['a', 'b']);
  expect(initialDepartureLinks([east, west], 'west')).toEqual(['b']);
  for (const source of [null, '', 'unknown', ['east', 'west']]) {
    expect(initialDepartureLinks([east, west], source)).toBeNull();
  }
  expect(initialDepartureLinks([{ ...east, canDepart: false }, west], 'east')).toBeNull();
  expect(initialDepartureLinks([{ ...east, departed: true }, west], 'east')).toBeNull();
});

it('剩余张数与人数使用各自的口径', () => {
  expect(remainingCards({ cardCount: 37, returnedCount: 7 })).toBe(30);
  expect(headcountLabel(null)).toBe('未登记');
  expect(headcountLabel(37)).toBe('37');
});

it('逾期、部分收回、待核对可同时存在，收齐时只保留核对标记', () => {
  const batch = { cardCount: 37, returnedCount: 7, status: 'overdue' as const, needsReview: true, source: 'MANUAL' as const };
  expect(batchBadges(batch).map(badge => badge.label)).toEqual(['逾期未收', '部分收回', '待核对']);
  expect(batchBadges({ ...batch, status: 'returned', returnedCount: 37 }).map(badge => badge.label))
    .toEqual(['已收齐', '待核对']);
  expect(batchBadges({ ...batch, status: 'in_use', needsReview: false, returnedCount: 0 }).map(badge => badge.label))
    .toEqual(['在用']);
});

it('LED-08 仅在用房卡显示审批撤销提示', () => {
  const batch = { cardCount: 2, returnedCount: 1, status: 'in_use' as const, needsReview: false, approvalRevoked: true, source: 'MANUAL' as const };
  expect(batchBadges(batch).map(b => b.label)).toContain('审批已撤销');
  expect(batchBadges({ ...batch, returnedCount: 2, status: 'returned' }).map(b => b.label)).toEqual(['已收齐']);
});

it('历史导入批次保留在用状态并标明来源', () => {
  expect(batchBadges({ cardCount: 2, returnedCount: 0, status: 'in_use', needsReview: true, source: 'IMPORT' })
    .map(badge => badge.label)).toEqual(['在用', '待核对', '导入']);
});
