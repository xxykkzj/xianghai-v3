import { CreateCardBatchSchema, ReturnCardsSchema, type CardBatch, type CreateCardBatch, type ReturnCards } from '@hms/contracts';
import { beijingToday, nextBusinessDate } from '../reports/presentation';

export const purposeLabels = {
  VISITOR: '访客', GUEST: '宾客卡', GUEST_AND_LEADER: '宾客卡 + 班主任卡',
} as const;

export type LedgerRoom = Pick<CardBatch['rooms'][number], 'roomId' | 'roomNumber' | 'buildingName'>;

export function roomLabel(room: LedgerRoom): string {
  return room.buildingName + '/' + room.roomNumber;
}

export function parseRooms(text: string, catalog: readonly LedgerRoom[], selected: readonly string[] = []) {
  const rooms = new Map(catalog.filter(room => selected.includes(room.roomId)).map(room => [room.roomId, room]));
  const errors: string[] = [];
  for (const raw of text.split(/[,，、;；\n]+/u)) {
    const value = raw.trim().replace(/\s*[／/]\s*/gu, '/');
    if (!value) continue;
    const qualified = catalog.filter(room => roomLabel(room) === value);
    const found = qualified.length ? qualified : catalog.filter(room => room.roomNumber === value);
    const room = found[0];
    if (found.length > 1) errors.push('房号「' + value + '」有重号，请指定楼栋：' + found.map(roomLabel).join('、') + '。');
    else if (!room) errors.push('未找到房间「' + value + '」。');
    else rooms.set(room.roomId, room);
  }
  if (rooms.size > 500) errors.push('每批最多登记 500 间房。');
  return { rooms: [...rooms.values()], errors };
}

export function newBatchForm(team: boolean) {
  return {
    recipientName: '', headcount: '', cardCount: '1', expiresOn: nextBusinessDate(beijingToday()),
    purpose: (team ? 'GUEST' : 'VISITOR') as CreateCardBatch['purpose'],
    teamName: '', remarks: '', cardNumbers: '',
  };
}

function positiveCount(text: string): number {
  return /^[0-9]+$/u.test(text.trim()) ? Number(text) : NaN;
}

export function parseBatchForm(
  fields: ReturnType<typeof newBatchForm>, rooms: CreateCardBatch['rooms'], team: boolean, registerOnly = false, manualFallback = false,
): { input: CreateCardBatch; error?: never } | { error: string; input?: never } {
  if (team && !fields.teamName.trim()) return { error: '请填写团队或部门。' };
  const result = CreateCardBatchSchema.safeParse({
    ...fields, headcount: fields.headcount.trim() ? positiveCount(fields.headcount) : null,
    cardCount: positiveCount(fields.cardCount),
    cardNumbers: fields.cardNumbers.split(/[\s,，、;；]+/u).filter(Boolean),
    rooms, registerOnly,
    ...(manualFallback && rooms.length && !registerOnly ? { manualFallback: true } : {}),
  });
  if (result.success) return { input: result.data };
  const issue = result.error.issues[0];
  const messages: Record<string, string> = {
    recipientName: '请填写领卡人（最多 100 字），请勿填入证件号或联系电话。',
    headcount: '人数请填有效的正整数，未知可留空。',
    cardCount: '卡数请填有效的正整数。', expiresOn: '请填写有效的到期日。',
    cardNumbers: issue && issue.path.length === 1 ? issue.message : '卡面号请填 1–6 位数字或 NO.000031。',
  };
  return { error: messages[String(issue?.path[0])] ?? issue?.message ?? '请核对登记资料。' };
}

export function parseReturnCount(text: string, remaining: number): number | null {
  const result = ReturnCardsSchema.safeParse({ count: positiveCount(text) });
  return result.success && result.data.count <= remaining ? result.data.count : null;
}

export function parseReturnForm(
  mode: 'all' | 'partial' | 'lock', amount: string, remaining: number, disabledInLock: boolean,
): ReturnCards | null {
  if (mode === 'lock') return disabledInLock ? { count: 0, markedDisabledInLock: true } : null;
  const count = parseReturnCount(mode === 'all' ? String(remaining) : amount, remaining);
  return count === null ? null : { count, ...(disabledInLock ? { markedDisabledInLock: true } : {}) };
}
