import { afterEach, expect, it, vi } from 'vitest';
import { RoomCurrentSchema } from '@hms/contracts';
import { initialBuilding, initialFloor, lastLocation, rememberFloor } from './location';
import { batchLink, cardBalance, cleaningLabel } from './room-detail';
import { canReassign, taskRoomLabel } from '../tasks';

const buildings = [{ id: 'empty', firstRoomFloorId: null }, { id: 'a', firstRoomFloorId: 'a2' }, { id: 'b', firstRoomFloorId: 'b1' }];
const floors = [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }];

afterEach(() => { vi.unstubAllGlobals(); });

it('首次跳过空楼和空层，全部为空时仍可选择', () => {
  expect(initialBuilding(buildings, null)?.id).toBe('a');
  expect(initialFloor(buildings[1]!, floors, null)).toBe('a2');
  expect(initialBuilding(buildings.slice(0, 1), null)?.id).toBe('empty');
  expect(initialBuilding([], null)).toBeUndefined();
  expect(initialFloor(buildings[0]!, [], null)).toBe('');
});

it('重进恢复上次楼栋和楼层，换楼过渡时的空值不覆盖选择，归档后回退', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  rememberFloor('b', 'b2');
  rememberFloor('a', '');
  expect(initialBuilding(buildings)?.id).toBe('b');
  expect(initialBuilding(buildings.slice(0, 2))?.id).toBe('a');
  rememberFloor('a', 'a3');
  expect(initialFloor(buildings[1]!, floors)).toBe('a3');
  expect(initialFloor(buildings[1]!, floors.slice(0, 2))).toBe('a2');
});

it('存储损坏或不可写不影响选楼', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{', setItem: () => { throw new Error('quota'); } });
  rememberFloor('b', 'b2');
  expect(lastLocation()).toBeNull();
  expect(initialBuilding(buildings)?.id).toBe('a');
});

it('房间详情展示批次的领卡人、团队、到期日、未收数和对应链接，已收齐仍可核对', () => {
  const id = crypto.randomUUID(), room = { buildingId: 'b', floorId: 'f', id: 'r' };
  const batch = { id, recipientName: '合成领卡人', expiresOn: '2026-12-23', issuedAt: '2026-12-21T00:00:00Z',
    rooms: ['云水寮 326', '东楼 326'], cardCount: 4, returnedCount: 1 };
  const stay = { id: crypto.randomUUID(), batch, teamName: '合成团队', departureOn: '2026-12-24', occupants: [] };
  expect(RoomCurrentSchema.parse({ stays: [stay], cleaning: null }).stays).toEqual([stay]);
  expect(cardBalance(batch)).toBe('整批未收 3 张');
  expect(cardBalance({ ...batch, returnedCount: 4 })).toBe('整批已收齐');
  expect(batchLink(room, id)).toBe(`/rooms?building=b&floor=f&room=r&batch=${id}`);
});

it('清扫任务显示状态及负责人，未领取时不虚构负责人', () => {
  const id = crypto.randomUUID();
  expect(cleaningLabel({ id, status: 'PENDING', assignee: null })).toBe('清扫待处理 · 尚未领取');
  expect(cleaningLabel({ id, status: 'IN_PROGRESS', assignee: '合成保洁' })).toBe('清扫进行中 · 负责人 合成保洁');
});

it('任务列表区分跨楼同号房，已分派且允许 ASSIGN 才有改派入口', () => {
  expect(taskRoomLabel({ buildingName: '云水寮', number: '326' })).toBe('云水寮 326');
  expect(taskRoomLabel({ buildingName: '东楼', number: '326' })).toBe('东楼 326');
  const assignee = { id: 'other', name: '合成保洁' };
  expect(canReassign({ assignee, allowedActions: ['ASSIGN'] })).toBe(true);
  expect(canReassign({ assignee, allowedActions: [] })).toBe(false);
  expect(canReassign({ assignee: null, allowedActions: ['ASSIGN'] })).toBe(false);
});
