import type { BuildingsResponseSchema, Floor } from '@hms/contracts';

type BuildingChoice = Pick<ReturnType<typeof BuildingsResponseSchema.parse>['buildings'][number], 'id' | 'firstRoomFloorId'>;
const key = 'hms:rooms:location';

export function rememberFloor(buildingId: string, floorId: string) {
  if (!buildingId || !floorId) return;
  try { localStorage.setItem(key, JSON.stringify({ buildingId, floorId })); }
  catch { /* 禁用本地存储时仍可正常切换楼层。 */ }
}

export function lastLocation() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved && typeof saved === 'object' && 'buildingId' in saved && 'floorId' in saved
      && typeof saved.buildingId === 'string' && typeof saved.floorId === 'string') {
      return { buildingId: saved.buildingId, floorId: saved.floorId };
    }
  } catch { /* 忽略失效或不可读的偏好。 */ }
  return null;
}

export function initialBuilding(buildings: BuildingChoice[], saved = lastLocation()) {
  return buildings.find(item => item.id === saved?.buildingId)
    ?? buildings.find(item => item.firstRoomFloorId) ?? buildings[0];
}

export function initialFloor(building: BuildingChoice, floors: Pick<Floor, 'id'>[], saved = lastLocation()) {
  const preferred = saved?.buildingId === building.id ? saved.floorId : null;
  return floors.find(item => item.id === preferred)?.id
    ?? floors.find(item => item.id === building.firstRoomFloorId)?.id ?? floors[0]?.id ?? '';
}
