import { describe, expect, it } from 'vitest';
import { ReturnCardsSchema } from '@hms/contracts';
import { selectDepartureRooms } from './ledger-departures.js';

const first = { linkId: '00000000-0000-4000-8000-00000000000a', roomId: 'room-a', stayId: 'stay-a' };
const second = { linkId: '00000000-0000-4000-8000-00000000000b', roomId: 'room-b', stayId: 'stay-b' };
const closed = { linkId: 'closed-link', roomId: 'closed-room', stayId: 'closed-stay' };
const registerOnly = { linkId: 'register-only-link', roomId: 'registered-room', stayId: null };
const rooms = [first, second, closed, registerOnly];
const inHouse = new Set([first.stayId, second.stayId, 'other-batch-stay']);

describe('LED-04 离店范围', () => {
  it('默认只选本批次当前在住的住宿段', () => {
    expect(selectDepartureRooms(rooms, inHouse)).toEqual([first, second]);
  });

  it('允许只选所指定的房间关联', () => {
    expect(selectDepartureRooms(rooms, inHouse, [second.linkId])).toEqual([second]);
  });

  it.each([closed.linkId, registerOnly.linkId, 'other-batch-link'])('整笔拒绝无效的关联 %s', linkId => {
    expect(() => selectDepartureRooms(rooms, inHouse, [first.linkId, linkId])).toThrow(
      expect.objectContaining({ code: 'STAY_SELECTION_INVALID' }),
    );
  });

  it('没有可离店的住宿段时拒绝', () => {
    expect(() => selectDepartureRooms([registerOnly, closed], inHouse)).toThrow(
      expect.objectContaining({ code: 'STAY_SELECTION_INVALID' }),
    );
  });
});

describe('LED-04 收卡请求', () => {
  const versions = { [first.linkId]: 2 };
  it.each([
    { count: 1 }, { count: 0, markedDisabledInLock: true },
    { count: 0, confirmDeparture: true, expectedStayVersions: versions },
  ])('收卡、单独注销或零张离店 %j', input => {
    const body = { ...input, expectedReturnedCount: 1 };
    expect(ReturnCardsSchema.parse(body)).toEqual(body);
  });

  it.each([
    { count: 1 },
    { count: 0, expectedReturnedCount: 0 },
    { count: 1, expectedReturnedCount: 0, confirmDeparture: true },
    { count: 1, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: {} },
    { count: 1, expectedReturnedCount: 0, confirmDeparture: false, departureLinkIds: [first.linkId] },
    { count: 1, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: versions, departureLinkIds: [] },
    { count: 1, expectedReturnedCount: 0, confirmDeparture: true, expectedStayVersions: versions, departureLinkIds: [first.linkId, first.linkId.toUpperCase()] },
  ])('拒绝缺版本、无操作或无效选房 %j', input => {
    expect(ReturnCardsSchema.safeParse(input).success).toBe(false);
  });
});
