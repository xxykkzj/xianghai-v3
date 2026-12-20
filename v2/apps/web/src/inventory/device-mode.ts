import {
  DesksResponseSchema, DevicesResponseSchema, FloorRoomsResponseSchema, FloorsResponseSchema, RoomResponseSchema,
  type Device, type DeviceDesk, type RoomDetail,
} from '@hms/contracts';
import { request } from '../api';
import { todayInShanghai } from './presentation';

export function missingLockCodeRoomNumbers(rooms: readonly Pick<RoomDetail, 'archived' | 'kind' | 'lockCode' | 'number'>[]) {
  return rooms.filter(room => !room.archived && room.kind === 'GUEST' && !room.lockCode?.trim()).map(room => room.number);
}

export function hasOnlineDeskForBuilding(
  buildingId: string,
  desks: readonly Pick<DeviceDesk, 'id' | 'active' | 'buildingIds'>[],
  devices: readonly Pick<Device, 'deskId' | 'state' | 'online'>[],
) {
  const onlineDeskIds = new Set(devices.filter(device => device.state === 'ACTIVE' && device.online).map(device => device.deskId));
  return desks.some(desk => desk.active && desk.buildingIds.includes(buildingId) && onlineDeskIds.has(desk.id));
}

export async function readMissingLockCodes(buildingId: string, signal: AbortSignal) {
  const { floors } = await request(`/api/buildings/${buildingId}/floors`, FloorsResponseSchema, { signal });
  const date = todayInShanghai();
  const floorRooms = await Promise.all(floors.filter(floor => !floor.archived).map(floor =>
    request(`/api/floors/${floor.id}/rooms?date=${date}`, FloorRoomsResponseSchema, { signal })));
  const guestRooms = floorRooms.flatMap(floor => floor.rooms.filter(room => !room.archived && room.kind === 'GUEST'));
  const missing: string[] = [];
  // Only room details expose lock codes. Limit concurrent reads while checking the whole building.
  const batchSize = 12;
  for (let start = 0; start < guestRooms.length; start += batchSize) {
    signal.throwIfAborted();
    const details = await Promise.all(guestRooms.slice(start, start + batchSize).map(async ({ id }) =>
      (await request(`/api/rooms/${id}`, RoomResponseSchema, { signal })).room));
    missing.push(...missingLockCodeRoomNumbers(details.filter(room => room.buildingId === buildingId)));
  }
  return missing;
}

export async function readOnlineDesk(buildingId: string, signal: AbortSignal) {
  const [{ desks }, { devices }] = await Promise.all([
    request('/api/desks', DesksResponseSchema, { signal }),
    request('/api/devices', DevicesResponseSchema, { signal }),
  ]);
  return hasOnlineDeskForBuilding(buildingId, desks, devices);
}
