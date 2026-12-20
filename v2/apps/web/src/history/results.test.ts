import { expect, it } from 'vitest';
import { historyName, historyPhone, historyRoom, historyStatus, historyTime } from './results';
import type { StayHistoryRecord } from '@hms/contracts';

const cardOnly: StayHistoryRecord = {
  id: 'card:synthetic', kind: 'card_only', person: null, room: null, actualCheckInAt: null, actualCheckOutAt: null,
  stay: null, reservation: null, move: null, batch: {
    id: '00000000-0000-4000-8000-000000000001', recipientName: '合成领卡人', teamName: null, cardCount: 2,
    returnedCount: 1, issuedAt: '2026-01-01T16:05:00.000Z', expiresOn: '2026-01-04', status: 'overdue',
    needsReview: false, markedDisabledInLock: false, cardNumbers: [],
  }, cards: [], status: 'overdue',
};

it('仅领卡使用领卡人姓名，实际到离时间留空', () => {
  expect(historyName(cardOnly)).toBe('合成领卡人');
  expect(historyTime(cardOnly.actualCheckInAt)).toBe('—');
  expect(historyTime(cardOnly.actualCheckOutAt)).toBe('—');
  expect(historyStatus(cardOnly.status)[1]).toBe('逾期未收齐');
});

it('关联批次的实际住宿显示领卡人，其他实际住宿显示住客', () => {
  const person = { id: '00000000-0000-4000-8000-000000000002', name: '合成住客', maskedPhone: null, maskedDocument: null };
  const stay = { ...cardOnly, kind: 'stay' as const, person };
  expect(historyName(stay)).toBe('合成领卡人');
  expect(historyName({ ...stay, batch: null })).toBe('合成住客');
});

it('显示北京日期、楼栋及原样房号并保持电话打码', () => {
  expect(historyTime(cardOnly.batch!.issuedAt)).toMatch(/2026.01.02.*00:05/u);
  expect(historyRoom({ id: 'synthetic', building: '东楼', number: '0201' })).toBe('东楼 0201');
  expect(historyPhone('13800000001')).toBe('138****0001');
  expect(historyPhone('138****0001')).toBe('138****0001');
});
