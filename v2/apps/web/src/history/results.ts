import type { StayHistoryRecord } from '@hms/contracts';
import { maskPhone } from '../people/mask-phone';
import type { StatusToken } from '../status/tokens';

export function historyRoom(room: StayHistoryRecord['room']) {
  return room ? `${room.building} ${room.number}` : '未登记';
}

export function historyName(row: StayHistoryRecord) {
  if (row.kind === 'card_only') return row.batch ? `领卡人 ${row.batch.recipientName}` : '领卡人未登记';
  if (row.person) return `住客 ${row.person.name}`;
  return row.batch ? `领卡人 ${row.batch.recipientName}，住客未登记` : '住客未登记';
}

export function historyPhone(phone: string | null) {
  return phone && /^\+?\d{8,}$/u.test(phone) ? maskPhone(phone) : phone;
}

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function historyTime(value: string | null) {
  return value ? beijing.format(new Date(value)) : '—';
}

export function historyStart(row: StayHistoryRecord) {
  if (row.kind !== 'card_only' && row.actualCheckInAt) return { label: '入住', at: row.actualCheckInAt };
  if (row.batch || row.kind === 'card_only') return { label: '领卡', at: row.batch?.issuedAt ?? null };
  return { label: '入住', at: null };
}

const statuses: Partial<Record<NonNullable<StayHistoryRecord['status']>, [StatusToken, string]>> = {
  IN_HOUSE: ['in-house', '在住'],
  CHECKED_OUT: ['available', '已离店'],
  MOVED: ['held', '已换房'],
  overdue: ['verify', '逾期未收齐'],
  in_use: ['held', '在用'],
  returned: ['available', '已收齐'],
};

export function historyStatus(status: StayHistoryRecord['status']): [StatusToken, string] {
  return (status && statuses[status]) || ['non-guest', '未登记'];
}

export const stayHistoryKindLabel = { stay: '实际入住', card_only: '仅领卡', other: '其他' } as const;
export const historyCardState = { ISSUED: '已发', LOST: '遗失', RETURNED: '已收回', REVOKED: '已注销' } as const;
