import { parseBusinessDate } from './business-date.js';

export function ledgerStatus(cardCount: number, returnedCount: number, expiresOn: string, today: string) {
  if (returnedCount === cardCount) return 'returned';
  return expiresOn < today ? 'overdue' : 'in_use';
}

export function ledgerReturnTotal(cardCount: number, returnedCount: number, count: number, markedDisabledInLock = false) {
  if (count === 0 && markedDisabledInLock) return returnedCount;
  if (!Number.isInteger(count) || count <= 0 || count > cardCount - returnedCount) return null;
  return returnedCount + count;
}

export function ledgerStayRange(today: string, expiresOn: string) {
  if (expiresOn < today || expiresOn === '9999-12-31') return null;
  // 当日到期的访客卡也要占当天，离店边界取最后有效日的次日。
  const end = new Date(parseBusinessDate(expiresOn) + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() + 1);
  return { from: today, to: end.toISOString().slice(0, 10) };
}
