import type { Reservation, RoomStay } from '@hms/contracts';
export const sourceLabels = { DINGTALK: '钉钉审批', FRONT_DESK: '前台预约', WALK_IN: '散客', TEAM: '团队' };
export const stayLabels: Record<RoomStay['status'], string> = { RESERVED: '待入住', IN_HOUSE: '已入住', CHECKED_OUT: '已退房', CANCELLED: '已取消', UNUSED: '未使用', REPLACED: '已调整', MOVED: '已换房', NO_SHOW: '未到' };
export function reservationStatus(reservation: Pick<Reservation, 'status'> & Partial<Pick<Reservation, 'stays'>>) {
  if (reservation.status === 'CANCELLED') return '已取消';
  if (reservation.status === 'PARTIALLY_CANCELLED') return '部分取消 · 保留已入住';
  if (!reservation.stays) return '有效预订';
  const inHouse = reservation.stays.some((stay) => stay.status === 'IN_HOUSE');
  if (inHouse) return reservation.stays.some((stay) => stay.status === 'RESERVED') ? '部分入住' : '已入住';
  if (reservation.stays.some(stay => stay.status === 'RESERVED')) return '待入住';
  return reservation.stays.length ? '住宿已结束' : '待入住';
}
export function documentLabel(type: string) { return ({ CN_ID: '身份证', PASSPORT: '护照', HK_MACAO_PERMIT: '港澳证件', TAIWAN_PERMIT: '台湾证件' } as Record<string, string>)[type] ?? '证件'; }
