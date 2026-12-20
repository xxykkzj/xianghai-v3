import type { CardBatch } from '@hms/contracts';
import type { StatusToken } from '../status/tokens';

export const remainingCards = (batch: Pick<CardBatch, 'cardCount' | 'returnedCount'>) =>
  Math.max(0, batch.cardCount - batch.returnedCount);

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
