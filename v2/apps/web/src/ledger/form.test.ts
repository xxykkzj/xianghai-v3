import { afterEach, describe, expect, it, vi } from 'vitest';
import { batchTimeBounds, newBatchForm, parseBatchForm, parseReturnCount, parseReturnForm, parseRooms, roomLabel, roomOccupancyLabel } from './form';

afterEach(() => { vi.useRealTimers(); });

describe('房卡登记表单', () => {
  it('默认到期日按北京时间跨月跨日，访客默认一张', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-03-31T15:59:59Z'));
    expect(newBatchForm(false)).toMatchObject({ purpose: 'VISITOR', cardCount: '1', expiresOn: '2025-04-01' });
    vi.setSystemTime(new Date('2025-03-31T16:00:00Z'));
    expect(newBatchForm(true)).toMatchObject({ purpose: 'GUEST', expiresOn: '2025-04-02' });
  });

  it('混合用途只记总数，空人数为 null，团队名称必填', () => {
    const team = { ...newBatchForm(true), purpose: 'GUEST_AND_LEADER' as const, recipientName: '合成领卡员', cardCount: '37' };
    expect(parseBatchForm(team, [], true)).toEqual({ error: '请填写团队或部门。' });
    expect(parseBatchForm({ ...team, teamName: '合成团队' }, [], true)).toMatchObject({
      input: { headcount: null, cardCount: 37, cardNumbers: [], rooms: [], registerOnly: false },
    });
  });

  it('拒绝无效数量及重复卡面号，保存规范化的选填卡面号', () => {
    const form = { ...newBatchForm(false), recipientName: '合成领卡员' };
    for (const invalid of ['0', '-1', '1.5', '1e2', '2147483648', '']) {
      expect(parseBatchForm({ ...form, cardCount: invalid }, [], false)).toHaveProperty('error');
    }
    expect(parseBatchForm({ ...form, headcount: '0' }, [], false)).toHaveProperty('error');
    expect(parseBatchForm({ ...form, cardNumbers: '31' }, [], false)).toMatchObject({ input: { cardNumbers: ['NO.000031'] } });
    expect(parseBatchForm({ ...form, cardCount: '2', cardNumbers: '31，NO.000031' }, [], false)).toHaveProperty('error');
    expect(parseBatchForm({ ...form, cardNumbers: '31，32' }, [], false)).toHaveProperty('error');
  });

  it('重号必须指定楼栋，合并输入与已选房间时按房源 ID 去重', () => {
    const east = { roomId: '1', roomNumber: '101', buildingName: '合成东楼' };
    const west = { roomId: '2', roomNumber: '101', buildingName: '合成西楼' };
    expect(parseRooms('101,999', [east, west])).toMatchObject({
      rooms: [], errors: [expect.stringContaining('合成东楼/101、合成西楼/101'), expect.stringContaining('999')],
    });
    expect(parseRooms('合成东楼 ／ 101、合成西楼/101\n合成东楼/101', [east, west], ['1'])).toEqual({
      rooms: [east, west], errors: [],
    });
  });

  it('房间标签带楼栋，区分跨栋同号并兼容仅有房号的旧回执', () => {
    expect(roomLabel({ roomNumber: '101', buildingName: '合成东楼' })).toBe('合成东楼/101');
    expect(roomLabel({ roomNumber: '101', buildingName: '合成西楼' })).toBe('合成西楼/101');
    expect(roomLabel({ roomNumber: '101' })).toBe('101');
  });

  it('只有实际在住或已离店的批次房间显示对应状态', () => {
    expect(roomOccupancyLabel({ canDepart: true, departed: false })).toBe('在住');
    expect(roomOccupancyLabel({ canDepart: false, departed: true })).toBe('已离店');
    expect(roomOccupancyLabel({ canDepart: false, departed: false })).toBe('');
    expect(roomOccupancyLabel({ canDepart: false })).toBe('');
  });

  it('收回数量只能是未收范围内的正整数', () => {
    for (const invalid of ['', '0', '-1', '1.5', '1e1', '31']) expect(parseReturnCount(invalid, 30)).toBeNull();
    expect(parseReturnCount('30', 30)).toBe(30);
    expect(parseReturnCount('1', 0)).toBeNull();
  });

  it('仅补记注销需要明确确认，收齐后仍可提交且数量为零', () => {
    expect(parseReturnForm('lock', '', { cardCount: 5, returnedCount: 5 }, false)).toBeNull();
    expect(parseReturnForm('lock', '', { cardCount: 5, returnedCount: 5 }, true)).toEqual({ count: 0, expectedReturnedCount: 5, markedDisabledInLock: true });
    expect(parseReturnForm('lock', '5', { cardCount: 10, returnedCount: 5 }, true)).toEqual({ count: 0, expectedReturnedCount: 5, markedDisabledInLock: true });
    expect(parseReturnForm('partial', '0', { cardCount: 5, returnedCount: 0 }, true)).toBeNull();
    expect(parseReturnForm('partial', '2', { cardCount: 6, returnedCount: 1 }, false)).toEqual({ count: 2, expectedReturnedCount: 1 });
  });

  it('人工补登确认只用于需要占房的登记', () => {
    const form = { ...newBatchForm(false), recipientName: '合成领卡员' };
    const rooms = [{ roomId: '00000000-0000-4000-8000-000000000001' }];
    expect(parseBatchForm(form, rooms, false, false, true).input).toHaveProperty('manualFallback', true);
    expect(parseBatchForm(form, rooms, false, true, true).input).not.toHaveProperty('manualFallback');
    expect(parseBatchForm(form, [], false, false, true).input).not.toHaveProperty('manualFallback');
  });

  it('实际制卡时间按北京时间提交，只允许最近七天', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T02:00:30Z'));
    const form = { ...newBatchForm(false), recipientName: '合成领卡员' };
    expect(batchTimeBounds()).toEqual({ earliest: '2026-12-13T10:01', latest: '2026-12-20T10:00' });
    expect(parseBatchForm(form, [], false).input).not.toHaveProperty('occurredAt');
    expect(parseBatchForm(form, [], false, false, false, '2026-12-13T10:01').input)
      .toHaveProperty('occurredAt', '2026-12-13T02:01:00.000Z');
    for (const invalid of ['', '2026-12-13T10:00', '2026-12-20T10:01', '2026-12-32T00:00']) {
      expect(parseBatchForm(form, [], false, false, false, invalid)).toHaveProperty('error');
    }
  });

  it('收卡和离店可一起提交，房间选择不能为空', () => {
    const linkId = '00000000-0000-4000-8000-000000000001';
    const stayId = '00000000-0000-4000-8000-000000000002';
    const room = { linkId, stayId, stayVersion: 4 };
    const batch = { cardCount: 5, returnedCount: 2 };
    expect(parseReturnForm('partial', '2', batch, false, [room])).toEqual({
      count: 2, expectedReturnedCount: 2, expectedStayVersions: { [stayId]: 4 }, confirmDeparture: true, departureLinkIds: [linkId],
    });
    expect(parseReturnForm('all', '', batch, false, [])).toBeNull();
    expect(parseReturnForm('lock', '', { cardCount: 5, returnedCount: 5 }, false, [room])).toMatchObject({ count: 0, confirmDeparture: true });
  });
});
