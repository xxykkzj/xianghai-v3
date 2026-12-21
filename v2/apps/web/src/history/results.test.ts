import { expect, it } from 'vitest';
import { historyName, historyPhone, historyRoom, historyStart, historyStatus, historyTime } from './results';
import type { StayHistoryRecord } from '@hms/contracts';

const cardOnly: StayHistoryRecord = {
  id: 'card:synthetic', kind: 'card_only', person: null, room: null, actualCheckInAt: null, actualCheckOutAt: null,
  stay: null, reservation: null, move: null, batch: {
    id: '00000000-0000-4000-8000-000000000001', recipientName: '合成领卡人', teamName: null, cardCount: 2,
    returnedCount: 1, issuedAt: '2026-01-01T16:05:00.000Z', expiresOn: '2026-01-04', status: 'overdue',
    needsReview: false, markedDisabledInLock: false, cardNumbers: [],
  }, cards: [], status: 'overdue',
};

const person = { id: '00000000-0000-4000-8000-000000000002', name: '合成住客', maskedPhone: null, maskedDocument: null };
const stay: StayHistoryRecord = {
  ...cardOnly, kind: 'stay', person, room: { id: 'synthetic', building: '东楼', number: '0201' },
  actualCheckInAt: '2026-01-01T16:05:00.000Z', status: 'IN_HOUSE',
};

it('仅领卡使用领卡人姓名，实际到离时间留空', () => {
  expect(historyName(cardOnly)).toBe('领卡人 合成领卡人');
  expect(historyTime(cardOnly.actualCheckInAt)).toBe('—');
  expect(historyTime(cardOnly.actualCheckOutAt)).toBe('—');
  expect(historyStatus(cardOnly.status)[1]).toBe('逾期未收齐');
});

it('有登记住客的实际住宿优先显示住客姓名', () => {
  expect(historyName(stay)).toBe('住客 合成住客');
  expect(historyName({ ...stay, batch: null })).toBe('住客 合成住客');
});

it('无登记住客的实际住宿明确标明住客未登记', () => {
  expect(historyName({ ...stay, person: null })).toBe('领卡人 合成领卡人，住客未登记');
  expect(historyName({ ...stay, person: null, batch: null })).toBe('住客未登记');
});

it('分别标注实际入住时间与领卡时间', () => {
  const actualCheckInAt = '2026-01-02T16:20:00.000Z';
  const arrival = historyStart({ ...stay, actualCheckInAt });
  expect(arrival.label).toBe('入住');
  expect(historyTime(arrival.at)).toMatch(/2026.01.03.*00:20/u);
  expect(historyStart(cardOnly)).toEqual({ label: '领卡', at: cardOnly.batch!.issuedAt });
  expect(historyStart({ ...stay, actualCheckInAt: null })).toEqual(historyStart(cardOnly));
  expect(historyStart({ ...stay, actualCheckInAt: null, batch: null })).toEqual({ label: '入住', at: null });
});

it('显示北京日期、楼栋及原样房号并保持电话打码', () => {
  expect(historyTime(cardOnly.batch!.issuedAt)).toMatch(/2026.01.02.*00:05/u);
  expect(historyRoom({ id: 'synthetic', building: '东楼', number: '0201' })).toBe('东楼 0201');
  expect(historyPhone('13800000001')).toBe('138****0001');
  expect(historyPhone('138****0001')).toBe('138****0001');
});
