import type { CardBatch } from '@hms/contracts';
import type { StatusToken } from '../status/tokens';
import { departureRooms } from './form';

export function initialDepartureLinks(
  rooms: Pick<CardBatch['rooms'][number], 'roomId' | 'linkId' | 'canDepart' | 'departed' | 'stayId'>[],
  sourceRoom: unknown,
) {
  // 仅台账入口省略房间参数，失效链接不能回退到整批。
  if (sourceRoom === undefined) return rooms.map(room => room.linkId);
  if (typeof sourceRoom !== 'string') return null;
  const source = rooms.find(room => room.roomId === sourceRoom.toLowerCase());
  return source?.canDepart && source.stayId && !source.departed ? [source.linkId] : null;
}

export const remainingCards = (batch: Pick<CardBatch, 'cardCount' | 'returnedCount'>) =>
  Math.max(0, batch.cardCount - batch.returnedCount);

export function returnAction(batch: CardBatch) {
  if (remainingCards(batch)) return { label: '收回', title: '收回房卡' };
  if (departureRooms(batch).length) return { label: '离店与注销', title: '离店与注销' };
  return batch.markedDisabledInLock ? null : { label: '补记注销', title: '补记必达注销' };
}

export const headcountLabel = (headcount: CardBatch['headcount']) => headcount === null ? '未登记' : String(headcount);

export function batchBadges(batch: Pick<CardBatch, 'cardCount' | 'returnedCount' | 'status' | 'needsReview' | 'approvalRevoked' | 'source'>) {
  const badges: { state: StatusToken; label: string }[] = [];
  if (remainingCards(batch) === 0) badges.push({ state: 'available', label: '已收齐' });
  else {
    if (batch.approvalRevoked) badges.push({ state: 'verify', label: '审批已撤销' });
    if (batch.status === 'overdue') badges.push({ state: 'verify', label: '逾期未收' });
    if (batch.returnedCount > 0) badges.push({ state: 'held', label: '部分收回' });
    if (badges.length === 0) badges.push({ state: 'in-house', label: '在用' });
  }
  if (batch.needsReview) badges.push({ state: 'verify', label: '待核对' });
  if (batch.source === 'IMPORT') badges.push({ state: 'non-guest', label: '导入' });
  return badges;
}
