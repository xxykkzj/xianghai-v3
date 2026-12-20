import { expect, it } from 'vitest';
import { hasOnlineDeskForBuilding, missingLockCodeRoomNumbers } from './device-mode';

it('列出未归档且门锁代号为空的客房', () => {
  expect(missingLockCodeRoomNumbers([
    { number: '101', kind: 'GUEST', archived: false, lockCode: null },
    { number: '102', kind: 'GUEST', archived: false, lockCode: ' LOCK-102 ' },
    { number: '103', kind: 'GUEST', archived: true, lockCode: null },
    { number: '库房', kind: 'UTILITY', archived: false, lockCode: null },
    { number: '201', kind: 'GUEST', archived: false, lockCode: '   ' },
  ])).toEqual(['101', '201']);
});

it('楼栋没有客房时没有缺失的门锁代号', () => {
  expect(missingLockCodeRoomNumbers([])).toEqual([]);
});

const desk = { id: 'desk-1', active: true, buildingIds: ['A', 'B'] };
const onlineDevice = { deskId: 'desk-1', state: 'ACTIVE', online: true } as const;

it('存在启用且在线的桌位覆盖目标楼栋', () => {
  expect(hasOnlineDeskForBuilding('B', [desk], [{ ...onlineDevice, online: false }, onlineDevice])).toBe(true);
});

it('只考虑启用且覆盖目标楼栋的桌位', () => {
  expect(hasOnlineDeskForBuilding('B', [{ ...desk, active: false }], [onlineDevice])).toBe(false);
  expect(hasOnlineDeskForBuilding('C', [desk], [onlineDevice])).toBe(false);
});

it('忽略离线、撤销和其他桌位的设备', () => {
  expect(hasOnlineDeskForBuilding('B', [desk], [
    { ...onlineDevice, online: false },
    { ...onlineDevice, state: 'REVOKED' },
    { ...onlineDevice, deskId: 'desk-2' },
  ])).toBe(false);
  expect(hasOnlineDeskForBuilding('B', [desk], [])).toBe(false);
});
