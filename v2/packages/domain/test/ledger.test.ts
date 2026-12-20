import { describe, expect, it } from 'vitest';
import { CardBatchQuerySchema, CreateCardBatchSchema, EditCardBatchRoomsSchema, ReturnCardsSchema } from '@hms/contracts';
import { businessDateAt, ledgerReturnTotal, ledgerStatus, ledgerStayRange } from '../src/index.js';

const input = { recipientName: '合成领卡人', cardCount: 3, expiresOn: '2028-02-29', purpose: 'VISITOR' };
const roomId = 'aaaaaaaa-aaaa-4000-8000-000000000001';
describe('LED-01 LED-02', () => {
  it('允许未知人数、空房间和未填卡面号', () => {
    expect(CreateCardBatchSchema.parse(input)).toMatchObject({ headcount: null, rooms: [], cardNumbers: [], registerOnly: false });
    expect(CreateCardBatchSchema.parse({ ...input, cardNumbers: [null, '31'] }).cardNumbers).toEqual([null, 'NO.000031']);
  });
  it.each([
    { headcount: 0 }, { cardCount: -1 }, { cardCount: 1.5 }, { recipientName: ' ' },
    { purpose: 'OTHER' }, { expiresOn: '2027-02-29' }, { cardNumbers: ['31', 'NO.000031'] },
    { cardNumbers: ['1', '2', '3', '4'] }, { rooms: [{ roomId }, { roomId: roomId.toUpperCase() }] },
    { issuedBy: roomId }, { remarks: '13800000000' },
  ])('拒绝无效录入 %j', patch => {
    expect(CreateCardBatchSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  });
  it('加房不能为空，移房需要原因', () => {
    expect(EditCardBatchRoomsSchema.safeParse({ action: 'add', rooms: [] }).success).toBe(false);
    expect(EditCardBatchRoomsSchema.safeParse({ action: 'remove', linkId: roomId, reason: '  ' }).success).toBe(false);
  });
  it('按北京时间处理当日到期、闰日、跨年和过期', () => {
    const today = businessDateAt('2028-02-28T16:00:00Z');
    expect(ledgerStayRange(today, today)).toEqual({ from: '2028-02-29', to: '2028-03-01' });
    expect(ledgerStayRange(today, '2028-12-31')?.to).toBe('2029-01-01');
    expect(ledgerStayRange(today, '2028-02-28')).toBeNull();
  });
});

describe('LED-03 LED-04', () => {
  it('默认在用，限制页大小并校验日期顺序', () => {
    expect(CardBatchQuerySchema.parse({ page: '2' })).toEqual({ page: 2, pageSize: 30, status: 'in_use' });
    expect(CardBatchQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(CardBatchQuerySchema.safeParse({ expiresFrom: '2028-03-01', expiresTo: '2028-02-29' }).success).toBe(false);
  });
  it('到期当天仍在用，次日逾期，收齐优先', () => {
    expect(ledgerStatus(3, 2, input.expiresOn, input.expiresOn)).toBe('in_use');
    expect(ledgerStatus(3, 2, input.expiresOn, '2028-03-01')).toBe('overdue');
    expect(ledgerStatus(3, 3, input.expiresOn, '2028-03-01')).toBe('returned');
  });
  it('允许单独注销，拒绝空操作', () => {
    expect(ReturnCardsSchema.safeParse({ expectedReturnedCount: 0, count: 0, markedDisabledInLock: true }).success).toBe(true);
    expect(ReturnCardsSchema.safeParse({ expectedReturnedCount: 0, count: 0, markedDisabledInLock: false }).success).toBe(false);
    expect(ledgerReturnTotal(3, 3, 0, true)).toBe(3);
    expect(ledgerReturnTotal(3, 0, 0, true)).toBe(0);
  });
  it('风险确认必须绑定快照，加房和创建使用相同参数', () => {
    const flags = { manualFallback: true, rooms: [{ roomId }], confirmCardRisk: { confirmed: true, snapshot: 'a'.repeat(64) } };
    expect(CreateCardBatchSchema.parse({ ...input, ...flags })).toMatchObject(flags);
    expect(EditCardBatchRoomsSchema.parse({ action: 'add', ...flags })).toMatchObject(flags);
    expect(CreateCardBatchSchema.safeParse({ ...input, confirmCardRisk: true }).success).toBe(false);
  });
  it('只收正整数张且累计不超发卡数', () => {
    for (const count of [-1, 0, 1.5]) {
      expect(ReturnCardsSchema.safeParse({ expectedReturnedCount: 0, count }).success).toBe(false);
      expect(ledgerReturnTotal(3, 1, count)).toBeNull();
    }
    expect(ledgerReturnTotal(3, 1, 2)).toBe(3);
    expect(ledgerReturnTotal(3, 1, 3)).toBeNull();
  });
});
