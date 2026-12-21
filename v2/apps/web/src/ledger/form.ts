import { CreateCardBatchSchema, ReturnCardsSchema, type CardBatch, type CreateCardBatch, type GenderPolicy, type ReturnCards, type RoomState } from '@hms/contracts';
import { beijingToday, nextBusinessDate } from '../reports/presentation';
import { instantToShanghaiInput, shanghaiInputToInstant } from '../stays/time';

export const purposeLabels = {
  VISITOR: '访客', GUEST: '宾客卡', GUEST_AND_LEADER: '宾客卡 + 班主任卡',
} as const;

export type LedgerRoom = Pick<CardBatch['rooms'][number], 'roomId' | 'roomNumber' | 'buildingName'> & {
  genderPolicy: GenderPolicy;
  state: Pick<RoomState, 'baseState' | 'needsVerification'>;
};
export type FieldIssue = { field: string; error: string };
export type RoomSelection = { rooms: CreateCardBatch['rooms']; issue?: FieldIssue; deferIssue?: true };

export function roomLabel(room: { roomNumber: string; buildingName?: string | undefined }): string {
  return room.buildingName ? room.buildingName + '/' + room.roomNumber : room.roomNumber;
}

export function roomOccupancyLabel(room: Pick<CardBatch['rooms'][number], 'canDepart' | 'departed'>): string {
  return room.departed ? '已离店' : room.canDepart ? '在住' : '';
}

const separator = /[,，、;；\n]/u;

export function roomToken(text: string, cursor: number) {
  let start = Math.max(0, Math.min(cursor, text.length)), end = start;
  while (start > 0 && !separator.test(text.charAt(start - 1))) --start;
  while (end < text.length && !separator.test(text.charAt(end))) ++end;
  return { start, end, query: text.slice(start, end).trim() };
}

export function normalizeRoomQuery(value: string): string {
  return value.replace(/\s+/gu, '').replace(/／/gu, '/').replace(/，/gu, ',');
}

function normalizedRoomLabels(room: LedgerRoom) {
  return {
    qualified: normalizeRoomQuery(roomLabel(room)),
    number: normalizeRoomQuery(room.roomNumber),
    joined: normalizeRoomQuery((room.buildingName ?? '') + room.roomNumber),
  };
}

export function replaceRoom(text: string, cursor: number, room: LedgerRoom) {
  const { start, end } = roomToken(text, cursor);
  const trailing = text.slice(end);
  // 末尾选房后自动补逗号，方便连续输入下一间；中间改写已有分隔符时不重复补。
  const prefix = text.slice(0, start) + roomLabel(room) + (trailing ? '' : '，');
  return { text: prefix + trailing, cursor: prefix.length };
}

type RoomSuggestions = { rooms: LedgerRoom[]; duplicate?: LedgerRoom };

function matchingRooms(query: string, catalog: readonly LedgerRoom[], excluded?: ReadonlySet<string>): RoomSuggestions {
  const normalized = normalizeRoomQuery(query).toLowerCase();
  const match = normalized.replaceAll('/', '');
  if (!match) return { rooms: [] };
  const matches = catalog.flatMap(room => {
    const { qualified, number, joined } = normalizedRoomLabels(room);
    const label = qualified.toLowerCase();
    if (!label.replaceAll('/', '').includes(match)) return [];
    const exact = label === normalized ? 2 : Number([number, joined].some(value => value.toLowerCase() === normalized));
    return [{ room, exact }];
  });
  const selectable = matches.filter(({ room }) => !excluded?.has(room.roomId));
  // 精确房间已选过时，回车不能改选房号相近的另一间。
  const bestExact = matches.find(({ exact }) => exact === 2) ?? matches.find(({ exact }) => exact === 1);
  if (bestExact && !selectable.some(({ exact }) => exact === bestExact.exact)) {
    return { rooms: [], duplicate: bestExact.room };
  }
  const rooms = selectable
    .sort((a, b) => b.exact - a.exact
      || Number(b.room.state.baseState === 'AVAILABLE') - Number(a.room.state.baseState === 'AVAILABLE'))
    .map(({ room }) => room);
  return { rooms };
}

export function suggestRooms(query: string, catalog: readonly LedgerRoom[], excluded?: ReadonlySet<string>) {
  return matchingRooms(query, catalog, excluded).rooms;
}

export function parseRooms(text: string, catalog: readonly LedgerRoom[], excluded?: ReadonlySet<string>) {
  const rooms = new Map<string, LedgerRoom>();
  const errors: { message: string; unmatched?: true }[] = [];
  const matches = catalog.map(room => ({ room, labels: normalizedRoomLabels(room) }));
  for (const raw of text.split(separator)) {
    const value = raw.trim().replace(/\s*[／/]\s*/gu, '/');
    const normalized = normalizeRoomQuery(raw);
    if (!normalized) continue;
    const qualified = matches.filter(({ labels }) => labels.qualified === normalized);
    const exact = qualified.length ? qualified : matches.filter(({ labels }) => labels.number === normalized || labels.joined === normalized);
    const found = exact.filter(({ room }) => !excluded?.has(room.roomId))
      .map(({ room }) => room);
    const room = found[0];
    if (found.length > 1) errors.push({ message: '房号「' + value + '」有重号，请指定楼栋：' + found.map(roomLabel).join('、') + '。' });
    else if (!room && exact.length) errors.push({ message: '本批已有房间「' + value + '」。' });
    else if (!room) errors.push({ message: '未找到房间「' + value + '」。', unmatched: true });
    else rooms.set(room.roomId, room);
  }
  if (rooms.size > 500) errors.push({ message: '每批最多登记 500 间房。' });
  return { rooms: [...rooms.values()], errors };
}

export function roomSuggestions(
  text: string, cursor: number, catalog: readonly LedgerRoom[], excluded?: ReadonlySet<string>,
  parsed = parseRooms(text, catalog, excluded),
): RoomSuggestions {
  const { start, end, query } = roomToken(text, cursor);
  const normalized = normalizeRoomQuery(query);
  if (!normalized) return { rooms: [] };
  const otherText = text.slice(0, start) + ',' + text.slice(end);
  const selected = new Set(excluded);
  for (const room of parseRooms(otherText, catalog, excluded).rooms) selected.add(room.roomId);
  const suggestions = matchingRooms(query, catalog, selected);
  if (!suggestions.duplicate && parsed.rooms.some(room => normalizeRoomQuery(roomLabel(room)) === normalized)) return { rooms: [] };
  return suggestions;
}

export function roomSelection(
  parsed: ReturnType<typeof parseRooms>, genders: Record<string, 'MALE' | 'FEMALE' | undefined>, editing = false,
): RoomSelection {
  const rooms = parsed.rooms.map(({ roomId, genderPolicy }) => {
    const gender = genderPolicy === 'ANY' ? genders[roomId] : undefined;
    return gender ? { roomId, gender } : { roomId };
  });
  const error = parsed.errors[0];
  if (error) return { rooms, issue: { field: 'rooms', error: error.message }, ...(editing && error.unmatched ? { deferIssue: true } : {}) };
  const missing = parsed.rooms.find(room => room.genderPolicy === 'ANY' && !genders[room.roomId]);
  if (missing) return { rooms, issue: { field: 'gender-' + missing.roomId, error: '请选择 ' + roomLabel(missing) + ' 的入住性别。' } };
  return { rooms };
}

export function roomIssueText(issue: unknown): string[] {
  if (!issue || typeof issue !== 'object' || !('message' in issue) || typeof issue.message !== 'string') return [];
  if (!('roomNumber' in issue) || typeof issue.roomNumber !== 'string') return [issue.message];
  const buildingName = 'buildingName' in issue && typeof issue.buildingName === 'string' ? issue.buildingName : undefined;
  return [roomLabel({ roomNumber: issue.roomNumber, buildingName }) + ' · ' + issue.message];
}

export function newBatchForm(team: boolean, fromApproval = false) {
  return {
    recipientName: '', headcount: '', cardCount: '1', expiresOn: nextBusinessDate(beijingToday()),
    purpose: (team || fromApproval ? 'GUEST' : 'VISITOR') as CreateCardBatch['purpose'],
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
): { input: CreateCardBatch; error?: never } | (FieldIssue & { input?: never }) {
  if (team && !fields.teamName.trim()) return { field: 'teamName', error: '请填写团队或部门。' };
  let occurredAt: string | undefined;
  if (actualTime !== undefined) {
    try { occurredAt = shanghaiInputToInstant(actualTime); }
    catch { return { field: 'actualTime', error: '请填写有效的实际制卡时间（北京时间）。' }; }
    const age = Date.now() - Date.parse(occurredAt);
    if (age < 0 || age > maxBackfillAge) return { field: 'actualTime', error: '实际制卡时间须在最近 7 天内。' };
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
  const field = String(issue?.path[0] ?? 'recipientName');
  return { field, error: messages[field] ?? issue?.message ?? '请核对登记资料。' };
}

export type ReturnMode = 'all' | 'partial' | 'lock' | null;

export function defaultDeparture(mode: ReturnMode, expiresOn: string, hasRooms: boolean, remaining = 1) {
  if (!mode || !hasRooms) return false;
  // 卡已收齐从“离店与注销”进入时，默认勾上办理离店。
  if (remaining === 0) return true;
  return mode === 'all' && expiresOn <= beijingToday();
}

export function returnFormIssue(
  mode: ReturnMode, amount: string,
  batch: Pick<CardBatch, 'cardCount' | 'returnedCount' | 'markedDisabledInLock'>,
  disabledInLock: boolean, depart: boolean,
  rooms: readonly Pick<CardBatch['rooms'][number], 'linkId'>[], selectedLinks: readonly string[],
): FieldIssue | undefined {
  if (!mode) return { field: 'returnMode', error: '请重新选择本次收回范围。' };
  const remaining = batch.cardCount - batch.returnedCount;
  if (mode === 'partial') {
    if (!amount.trim()) return { field: 'amount', error: '请填写本次收回张数。' };
    if (parseReturnCount(amount, remaining) === null) return { field: 'amount', error: '请输入 1 至 ' + remaining + ' 的整数。' };
  }
  if (depart && !rooms.some(room => selectedLinks.includes(room.linkId))) {
    return { field: rooms[0] ? 'departure-' + rooms[0].linkId : 'depart', error: '请至少选择一间离店房间。' };
  }
  if (mode === 'lock' && !disabledInLock && !depart) {
    if (!batch.markedDisabledInLock && !rooms.length) {
      return { field: 'disabledInLock', error: '请勾选已在必达确认本批全部注销。' };
    }
    if (batch.markedDisabledInLock && rooms.length) {
      return { field: 'depart', error: '请勾选办理离店。' };
    }
    return remaining === 0
      ? { field: 'depart', error: '请勾选办理离店或已在必达确认注销。' }
      : { field: 'disabledInLock', error: '请勾选已在必达确认注销或同时办理离店。' };
  }
  return undefined;
}

export function parseReturnCount(text: string, remaining: number): number | null {
  const count = positiveCount(text);
  return count > 0 && count <= remaining ? count : null;
}

export function parseReturnForm(
  mode: ReturnMode, amount: string,
  batch: Pick<CardBatch, 'cardCount' | 'returnedCount'> & { rooms: readonly { linkId: string }[] }, disabledInLock: boolean,
  departures?: Pick<CardBatch['rooms'][number], 'linkId' | 'stayId' | 'stayVersion'>[],
): ReturnCards | null {
  if (!mode) return null;
  const remaining = batch.cardCount - batch.returnedCount;
  const count = mode === 'lock' ? 0 : parseReturnCount(mode === 'all' ? String(remaining) : amount, remaining);
  if (count === null) return null;
  const result = ReturnCardsSchema.safeParse({
    count, expectedReturnedCount: batch.returnedCount,
    ...(disabledInLock ? { markedDisabledInLock: true, expectedRoomLinkIds: batch.rooms.map(room => room.linkId) } : {}),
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
