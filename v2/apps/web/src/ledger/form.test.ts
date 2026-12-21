import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  batchTimeBounds, defaultDeparture, newBatchForm, normalizeRoomQuery, parseBatchForm, parseReturnCount, parseReturnForm,
  parseRooms, replaceRoom, returnFormIssue, roomIssueText, roomLabel, roomOccupancyLabel, roomSelection, roomSuggestions,
  suggestRooms, type LedgerRoom,
} from './form';

afterEach(() => { vi.useRealTimers(); });

describe('房卡登记表单', () => {
  it('LED-01 LED-08 默认到期日按北京时间跨月跨日，手工默认访客，审批默认宾客卡', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-03-31T15:59:59Z'));
    expect(newBatchForm(false)).toMatchObject({ purpose: 'VISITOR', cardCount: '1', expiresOn: '2025-04-01' });
    expect(newBatchForm(false, true).purpose).toBe('GUEST');
    vi.setSystemTime(new Date('2025-03-31T16:00:00Z'));
    expect(newBatchForm(true)).toMatchObject({ purpose: 'GUEST', expiresOn: '2025-04-02' });
  });

  it('混合用途只记总数，空人数为 null，团队名称必填', () => {
    const team = { ...newBatchForm(true), purpose: 'GUEST_AND_LEADER' as const, recipientName: '合成领卡员', cardCount: '37' };
    expect(parseBatchForm(team, [], true)).toEqual({ field: 'teamName', error: '请填写团队或部门。' });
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

  const east: LedgerRoom = { roomId: '1', roomNumber: '101', buildingName: '合成东楼', genderPolicy: 'ANY',
    state: { baseState: 'AVAILABLE', needsVerification: false } };
  const west: LedgerRoom = { ...east, roomId: '2', buildingName: '合成西楼', genderPolicy: 'FEMALE',
    state: { baseState: 'NEEDS_CLEANING', needsVerification: false } };

  it('重号必须指定楼栋，重复房间按房源 ID 去重', () => {
    expect(parseRooms('101,999', [east, west])).toMatchObject({
      rooms: [], errors: [{ message: expect.stringContaining('合成东楼/101、合成西楼/101') },
        { message: expect.stringContaining('999'), unmatched: true }],
    });
    expect(parseRooms('合成东楼 ／ 101、合成西楼/101\n合成东楼/101', [east, west])).toEqual({
      rooms: [east, west], errors: [],
    });
  });

  it('LED-01 LED-02 房号提示优先完全匹配，同等匹配默认选可入住，排除已选房间', () => {
    const rooms = [east, west].map(room => ({ ...room, roomNumber: '102' }));
    expect(suggestRooms('102', rooms).map(room => room.state.baseState)).toEqual(['AVAILABLE', 'NEEDS_CLEANING']);
    const occupied: LedgerRoom = { ...rooms[1]!, state: { baseState: 'IN_HOUSE', needsVerification: false } };
    const partial: LedgerRoom = { ...rooms[0]!, roomId: '3', roomNumber: '1020' };
    expect(roomSuggestions('102', 3, [occupied, partial, rooms[0]!]).rooms).toEqual([rooms[0], occupied, partial]);
    expect(roomSuggestions('10', 2, [occupied, partial]).rooms).toEqual([partial, occupied]);
    expect(roomSuggestions('102', 3, [occupied]).rooms).toEqual([occupied]);
    const occupiedEast: LedgerRoom = { ...rooms[0]!, state: occupied.state };
    const catalog = [partial, occupiedEast, rooms[1]!];
    for (const query of ['合成东楼102', ' 合成 东楼　102 ', '合成东楼 / 102', '合成东楼 ／ 102']) {
      expect(suggestRooms(query, catalog)[0]).toBe(occupiedEast);
      expect(parseRooms(query, catalog)).toEqual({ rooms: [occupiedEast], errors: [] });
    }
    expect(roomSuggestions('合成东楼102', 7, catalog).rooms[0]).toBe(occupiedEast);
    const alreadySelected = '合成东楼/102，合成东楼102';
    expect(roomSuggestions(alreadySelected, alreadySelected.length, catalog)).toEqual({ rooms: [], duplicate: occupiedEast });
    const repeatedLabel = '合成东楼/102，合成东楼/102';
    expect(roomSuggestions(repeatedLabel, repeatedLabel.length, catalog)).toEqual({ rooms: [], duplicate: occupiedEast });
    expect(roomSuggestions('合成东楼/102，102', 12, catalog).rooms[0]).toBe(rooms[1]);
    const excluded = new Set([occupiedEast.roomId]);
    expect(roomSuggestions('合成东楼102', 7, catalog, excluded)).toEqual({ rooms: [], duplicate: occupiedEast });
    expect(roomSuggestions('102', 3, catalog, excluded).rooms[0]).toBe(rooms[1]);
    expect(roomSuggestions('合成东楼1020', 8, catalog, excluded).rooms[0]).toBe(partial);
    expect(parseRooms('合成东楼102，102', catalog, excluded)).toEqual({
      rooms: [rooms[1]], errors: [{ message: '本批已有房间「合成东楼102」。' }],
    });
    for (const query of ['东楼', '东楼1', '东楼 ／ 10']) expect(suggestRooms(query, rooms)).toEqual([rooms[0]]);
    expect(suggestRooms('', rooms)).toEqual([]);
    expect(normalizeRoomQuery(' 合成 东楼 ／ 102， ')).toBe('合成东楼/102,');
    expect(replaceRoom('102', 3, rooms[0]!)).toEqual({ text: '合成东楼/102，', cursor: 9 });
    expect(replaceRoom('合成东楼/102，102', 12, rooms[1]!)).toEqual({ text: '合成东楼/102，合成西楼/102，', cursor: 18 });
    expect(replaceRoom('西楼，东楼1、103', 5, rooms[0]!)).toEqual({ text: '西楼，合成东楼/102、103', cursor: 11 });
    expect(roomSuggestions('102', 3, rooms).rooms).toEqual(rooms);
    expect(roomSuggestions('合成东楼/102，102', 12, rooms).rooms).toEqual([rooms[1]]);
    expect(roomSuggestions('合成东楼/102，', 9, rooms)).toEqual({ rooms: [] });
    expect(roomSuggestions(' 合成东楼 ／ 102 ', 12, rooms)).toEqual({ rooms: [] });
    expect(roomSuggestions('合成东楼/102', 8, rooms)).toEqual({ rooms: [] });
    expect(parseRooms(' 合成 东楼 ／ 102 ', rooms)).toEqual({ rooms: [rooms[0]], errors: [] });
  });

  it('LED-02 输入中暂缓未找到房间的提示，重号和漏选性别仍能定位', () => {
    const select = (text: string) => roomSelection(parseRooms(text, [east, west]), {});
    expect(select('合成西楼/101，999').issue).toMatchObject({ field: 'rooms', error: expect.stringContaining('999') });
    expect(roomSelection(parseRooms('合成西楼/101，999', [east, west]), {}, true)).toEqual({
      rooms: [{ roomId: '2' }], issue: { field: 'rooms', error: '未找到房间「999」。' }, deferIssue: true,
    });
    expect(roomSelection(parseRooms('101', [east, west]), {}, true)).not.toHaveProperty('deferIssue');
    expect(select('101').issue?.field).toBe('rooms');
    expect(select(roomLabel(east)).issue).toEqual({ field: 'gender-1', error: '请选择 合成东楼/101 的入住性别。' });
    expect(select(roomLabel(west))).toEqual({ rooms: [{ roomId: '2' }] });
    expect(select('')).toEqual({ rooms: [] });
    expect(roomSelection(parseRooms(roomLabel(east), [east]), { '1': 'MALE' })).toEqual({ rooms: [{ roomId: '1', gender: 'MALE' }] });
    expect(parseBatchForm(newBatchForm(false), [], false)).toMatchObject({ field: 'recipientName' });
  });

  it('收回全部在到期时默认离店，卡已收齐且有在住房间从离店与注销进入时默认离店', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T16:00:00Z'));
    expect(defaultDeparture('all', '2026-12-20', true)).toBe(true);
    expect(defaultDeparture('all', '2026-12-21', true)).toBe(true);
    expect(defaultDeparture('all', '2026-12-22', true)).toBe(false);
    expect(defaultDeparture('all', '2026-12-21', false)).toBe(false);
    expect(defaultDeparture('partial', '2026-12-21', true)).toBe(false);
    expect(defaultDeparture('lock', '2026-12-20', true)).toBe(false);
    expect(defaultDeparture('lock', '2026-12-22', true, 0)).toBe(true);
    expect(defaultDeparture('lock', '2026-12-20', false, 0)).toBe(false);
    expect(defaultDeparture('lock', '2026-12-20', true, 2)).toBe(false);
    expect(defaultDeparture(null, '2026-12-20', true)).toBe(false);
  });

  it('冲突带楼栋和房号，旧回执仍能显示原因', () => {
    expect(roomIssueText({ ...west, message: '待清扫' })).toEqual(['合成西楼/101 · 待清扫']);
    expect(roomIssueText({ roomNumber: '101', message: '待清扫' })).toEqual(['101 · 待清扫']);
    expect(roomIssueText({ message: '请核对' })).toEqual(['请核对']);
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

  it('LED-04 仅补记注销需要明确确认，收齐后仍可提交且数量为零', () => {
    const batch = { cardCount: 5, returnedCount: 5, rooms: [] };
    const confirmation = { count: 0, expectedReturnedCount: 5, markedDisabledInLock: true, expectedRoomLinkIds: [] };
    expect(parseReturnForm('lock', '', batch, false)).toBeNull();
    expect(parseReturnForm('lock', '', batch, true)).toEqual(confirmation);
    expect(parseReturnForm('lock', '5', { ...batch, cardCount: 10 }, true)).toEqual(confirmation);
    expect(parseReturnForm('partial', '0', { ...batch, returnedCount: 0 }, true)).toBeNull();
    expect(parseReturnForm('partial', '2', { ...batch, returnedCount: 1 }, false)).toEqual({ count: 2, expectedReturnedCount: 1 });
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

  it('LED-04 收卡和离店可一起提交，注销覆盖整批，离店只含勾选房间', () => {
    const linkId = '00000000-0000-4000-8000-000000000001';
    const stayId = '00000000-0000-4000-8000-000000000002';
    const room = { linkId, stayId, stayVersion: 4 };
    const other = { linkId: '00000000-0000-4000-8000-000000000003' };
    const batch = { cardCount: 5, returnedCount: 2, markedDisabledInLock: false, rooms: [room, other] };
    const returnedBatch = { ...batch, returnedCount: 5 };
    expect(parseReturnForm(null, '2', batch, true, [room])).toBeNull();
    expect(returnFormIssue(null, '', batch, false, false, [room], [])).toMatchObject({ field: 'returnMode' });
    const disabledBatch = { ...batch, markedDisabledInLock: true };
    expect(parseReturnForm('lock', '', disabledBatch, false)).toBeNull();
    expect(parseReturnForm('lock', '', disabledBatch, false, [])).toBeNull();
    expect(parseReturnForm('lock', '', disabledBatch, false, [room])).toEqual({
      count: 0, expectedReturnedCount: 2, expectedStayVersions: { [stayId]: 4 }, confirmDeparture: true, departureLinkIds: [linkId],
    });
    expect(parseReturnForm('partial', '2', batch, true, [room])).toMatchObject({
      markedDisabledInLock: true, expectedRoomLinkIds: [linkId, other.linkId], departureLinkIds: [linkId],
    });
    expect(parseReturnForm('partial', '2', batch, false, [room])).toEqual({
      count: 2, expectedReturnedCount: 2, expectedStayVersions: { [stayId]: 4 }, confirmDeparture: true, departureLinkIds: [linkId],
    });
    expect(parseReturnForm('all', '', batch, false, [])).toBeNull();
    expect(parseReturnForm('lock', '', returnedBatch, false, [room])).toMatchObject({ count: 0, confirmDeparture: true });
    expect(returnFormIssue('partial', '', batch, false, false, [room], [linkId])).toEqual({ field: 'amount', error: '请填写本次收回张数。' });
    expect(returnFormIssue('partial', '9', batch, false, false, [room], [linkId])).toEqual({ field: 'amount', error: '请输入 1 至 3 的整数。' });
    expect(returnFormIssue('all', '', batch, false, true, [room], [])).toEqual({ field: 'departure-' + linkId, error: '请至少选择一间离店房间。' });
    expect(returnFormIssue('lock', '', returnedBatch, false, false, [room], [linkId])).toEqual({ field: 'depart', error: '请勾选办理离店或已在必达确认注销。' });
    expect(returnFormIssue('lock', '', returnedBatch, false, false, [], [])).toEqual({ field: 'disabledInLock', error: '请勾选已在必达确认本批全部注销。' });
    expect(returnFormIssue('lock', '', { ...returnedBatch, markedDisabledInLock: true }, false, false, [room], [linkId]))
      .toEqual({ field: 'depart', error: '请勾选办理离店。' });
    expect(returnFormIssue('lock', '', returnedBatch, false, true, [room], [linkId])).toBeUndefined();
  });
});
