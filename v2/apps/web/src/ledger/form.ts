import { CreateCardBatchSchema, ReturnCardsSchema, type CardBatch, type CreateCardBatch, type ReturnCards } from '@hms/contracts';
import { beijingToday, nextBusinessDate } from '../reports/presentation';
import { instantToShanghaiInput, shanghaiInputToInstant } from '../stays/time';

export const purposeLabels = {
  VISITOR: '访客', GUEST: '宾客卡', GUEST_AND_LEADER: '宾客卡 + 班主任卡',
} as const;

export type LedgerRoom = Pick<CardBatch['rooms'][number], 'roomId' | 'roomNumber' | 'buildingName'>;

export function roomLabel(room: { roomNumber: string; buildingName?: string | undefined }): string {
  return room.buildingName ? room.buildingName + '/' + room.roomNumber : room.roomNumber;
}

export function roomOccupancyLabel(room: Pick<CardBatch['rooms'][number], 'canDepart' | 'departed'>): string {
  return room.departed ? '已离店' : room.canDepart ? '在住' : '';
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

const maxBackfillAge = 7 * 86_400_000;

export function batchTimeBounds(now = Date.now()) {
  return {
    latest: instantToShanghaiInput(new Date(now).toISOString()),
    earliest: instantToShanghaiInput(new Date(Math.ceil((now - maxBackfillAge) / 60_000) * 60_000).toISOString()),
  };
}

export function parseBatchForm(
  fields: ReturnType<typeof newBatchForm>, rooms: CreateCardBatch['rooms'], team: boolean, registerOnly = false, manualFallback = false, actualTime?: string,
): { input: CreateCardBatch; error?: never } | { error: string; input?: never } {
  if (team && !fields.teamName.trim()) return { error: '请填写团队或部门。' };
  let occurredAt: string | undefined;
  if (actualTime !== undefined) {
    try { occurredAt = shanghaiInputToInstant(actualTime); }
    catch { return { error: '请填写有效的实际制卡时间（北京时间）。' }; }
    const age = Date.now() - Date.parse(occurredAt);
    if (age < 0 || age > maxBackfillAge) return { error: '实际制卡时间须在最近 7 天内。' };
  }
  const result = CreateCardBatchSchema.safeParse({
    ...fields, headcount: fields.headcount.trim() ? positiveCount(fields.headcount) : null,
    cardCount: positiveCount(fields.cardCount),
    cardNumbers: fields.cardNumbers.split(/[\s,，、;；]+/u).filter(Boolean),
    rooms, registerOnly, ...(occurredAt ? { occurredAt } : {}),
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
  const count = positiveCount(text);
  return count > 0 && count <= remaining ? count : null;
}

export function parseReturnForm(
  mode: 'all' | 'partial' | 'lock', amount: string, batch: Pick<CardBatch, 'cardCount' | 'returnedCount'>, disabledInLock: boolean,
  departures?: Pick<CardBatch['rooms'][number], 'linkId' | 'stayId' | 'stayVersion'>[],
): ReturnCards | null {
  const remaining = batch.cardCount - batch.returnedCount;
  const count = mode === 'lock' ? 0 : parseReturnCount(mode === 'all' ? String(remaining) : amount, remaining);
  if (count === null) return null;
  const result = ReturnCardsSchema.safeParse({
    count, expectedReturnedCount: batch.returnedCount, ...(disabledInLock ? { markedDisabledInLock: true } : {}),
    ...(departures ? {
      confirmDeparture: true, departureLinkIds: departures.map(room => room.linkId),
      expectedStayVersions: Object.fromEntries(departures.map(room => [room.stayId, room.stayVersion])),
    } : {}),
  });
  return result.success ? result.data : null;
}

export function departureRooms(batch: CardBatch) {
  return batch.rooms.filter(room => room.canDepart ?? room.stayId !== null);
}
