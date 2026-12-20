import { parseBusinessDate } from './business-date.js';
import type { AllocationIssue, ResolvedPlacement, AllocationPlacement, AllocationPreviewResponse, AllocationRecommendation, AllocationRoom, PersonGender, ReservationMode, ReservationWarning } from '@hms/contracts';
import type { DateRange } from './room-state.js';
export interface AllocationMember { id: string; personId: string; gender: PersonGender | null; status: 'ACTIVE' | 'CANCELLED' | 'REMOVED'; during?: DateRange; completed?: boolean }
/** Safe history facts: current member plans are compared with completed original plans. */
export interface AllocationCompletionFact {
  id: string; memberId: string; active: boolean; releaseKind: string | null;
  previousOccupantId: string | null; originalDuring: DateRange | null; closedPlannedDuring?: DateRange | null;
}
export interface AllocationStayFact {
  id: string; reservationId: string; reservationReference: string; roomId: string; during: DateRange;
  status: 'RESERVED' | 'IN_HOUSE'; allocationMode: 'EXCLUSIVE' | 'SHARED'; gender: PersonGender;
  bedAssignments: readonly { memberId: string; personId: string; bedId: string }[]; heldBedIds: readonly string[]; hasUnreturnedCards: boolean; capacityRetained?: boolean;
}
export interface AllocationRoomFact extends AllocationRoom { archived: boolean; closures: readonly { during: DateRange; reason: string }[] }
export interface PersonHoldFact { personId: string; memberId: string; stayId: string; reservationId: string; reservationReference: string; during: DateRange }
export interface AllocationContext {
  reservation: { id: string; mode: ReservationMode; during: DateRange; status: 'ACTIVE' | 'PARTIALLY_CANCELLED' | 'CANCELLED' };
  members: readonly AllocationMember[]; rooms: readonly AllocationRoomFact[]; stays: readonly AllocationStayFact[]; personHolds: readonly PersonHoldFact[];
}
export interface RosterMembershipFact { personId: string; reservationId: string; reservationReference: string; mode: ReservationMode; during: DateRange }
function overlaps(a: DateRange, b: DateRange): boolean { return a.from < b.to && b.from < a.to; }
function contains(outer: DateRange, inner: DateRange): boolean { return outer.from <= inner.from && inner.to <= outer.to; }
function validRange(range: DateRange): boolean { try { parseBusinessDate(range.from); parseBusinessDate(range.to); return range.from < range.to; } catch { return false; } }
/** Closing plan snapshots include extensions. A moved segment contributes only through a completed successor; gaps remain unfulfilled. */
export function completedAllocationMemberIds(members: readonly { id: string; during: DateRange }[], facts: readonly AllocationCompletionFact[]): string[] {
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const completedRanges = new Map<string, DateRange[]>();
  for (const terminal of facts) {
    if (terminal.active || (terminal.releaseKind !== 'CHECKED_OUT' && terminal.releaseKind !== 'NO_SHOW')) continue;
    const ranges = completedRanges.get(terminal.memberId) ?? [];
    const visited = new Set<string>(); let cursor: AllocationCompletionFact | undefined = terminal;
    while (cursor && !visited.has(cursor.id)) {
      if (cursor.memberId !== terminal.memberId || cursor.active || (cursor.id !== terminal.id && cursor.releaseKind !== 'MOVED')) break;
      visited.add(cursor.id);
      const planned = cursor.closedPlannedDuring ?? cursor.originalDuring;
      if (planned && validRange(planned)) ranges.push(planned);
      cursor = cursor.previousOccupantId ? byId.get(cursor.previousOccupantId) : undefined;
    }
    completedRanges.set(terminal.memberId, ranges);
  }
  return members.filter((member) => {
    if (!validRange(member.during)) return false;
    const ranges = [...(completedRanges.get(member.id) ?? [])].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    let through = member.during.from;
    for (const range of ranges) {
      if (range.from > through) break;
      if (range.to > through) through = range.to;
      if (through >= member.during.to) return true;
    }
    return false;
  }).map((member) => member.id);
}
function problem(code: AllocationIssue['code'], message: string, row?: AllocationPlacement, room?: AllocationRoomFact, other?: { reservationId: string; reservationReference: string; during: DateRange }): AllocationIssue {
  return { code, message, clientId: row?.clientId ?? null, roomId: room?.id ?? row?.roomId ?? null, roomNumber: room?.number ?? null,
    memberIds: row?.mode === 'PERSON' ? [...row.memberIds] : [], reservationId: other?.reservationId ?? null,
    reservationReference: other?.reservationReference ?? null, during: other?.during ?? row?.during ?? null };
}
/** An explicit stayId preserves identities only when every allocation fact is unchanged. */
export function isUnchangedAllocation(stay: AllocationStayFact, row: AllocationPlacement, mode: ReservationMode): boolean {
  if (stay.capacityRetained || stay.status !== 'RESERVED' || row.stayId !== stay.id || row.mode !== mode || row.roomId !== stay.roomId
    || row.during.from !== stay.during.from || row.during.to !== stay.during.to || row.allocationMode !== stay.allocationMode) return false;
  if (row.mode === 'ROOM_BLOCK') return row.gender === stay.gender && stay.bedAssignments.length === 0;
  const expected = new Set(stay.bedAssignments.map((a) => a.memberId));
  return new Set(row.memberIds).size === row.memberIds.length && expected.size === row.memberIds.length && row.memberIds.every((id) => expected.has(id));
}
/** Full target plan replaces this reservation’s RESERVED stays; IN_HOUSE facts remain. The caller locks and revalidates before committing. */
export function validateAllocation(context: AllocationContext, placements: readonly AllocationPlacement[], policy: 'REPLACE_RESERVED' | 'APPEND' = 'REPLACE_RESERVED'): AllocationPreviewResponse {
  const issues: AllocationIssue[] = []; const resolved: ResolvedPlacement[] = [];
  const reserved = context.stays.filter((stay) => policy === 'REPLACE_RESERVED' && stay.reservationId === context.reservation.id && stay.status === 'RESERVED' && !stay.capacityRetained);
  const preserved = new Set(reserved.filter((stay) => placements.some((row) => isUnchangedAllocation(stay, row, context.reservation.mode))).map((stay) => stay.id));
  const replacements = new Set(reserved.filter((stay) => !preserved.has(stay.id)).map((stay) => stay.id));
  const referencedStays = new Set<string>(); const clientIds = new Set<string>();
  for (const stay of reserved) if (!preserved.has(stay.id) && stay.hasUnreturnedCards) {
    issues.push({ ...problem('CARD_RETURN_REQUIRED', '请先处理本订单待入住段尚未收回的房卡，再保存完整分房方案。', undefined, context.rooms.find((room) => room.id === stay.roomId), stay), roomId: stay.roomId });
  }
  if (context.reservation.status !== 'ACTIVE') issues.push(problem('RESERVATION_STATE_CONFLICT', '订单已取消，请先按原取消批次恢复。'));
  for (const row of placements) {
    if (clientIds.has(row.clientId)) issues.push(problem('MEMBER_INVALID', '分房行编号重复，请刷新方案。', row));
    clientIds.add(row.clientId);
    if (!row.stayId) continue;
    if (policy === 'APPEND') { issues.push(problem('RESERVATION_STATE_CONFLICT', '新增安排不能改写原住宿段。', row)); continue; }
    const old = context.stays.find((stay) => stay.id === row.stayId);
    if (!old || old.reservationId !== context.reservation.id || old.status !== 'RESERVED' || old.capacityRetained || referencedStays.has(old.id)) {
      issues.push(problem('RESERVATION_STATE_CONFLICT', '原住宿段不能调整，已入住段请使用住宿操作。', row));
    } else referencedStays.add(old.id);
  }
  const existing = context.stays.filter((stay) => !replacements.has(stay.id));
  const members = new Map(context.members.map((member) => [member.id, member]));
  const rooms = new Map(context.rooms.map((room) => [room.id, room]));
  for (const row of placements) {
    const room = rooms.get(row.roomId); const start = issues.length;
    const unchanged = row.stayId && preserved.has(row.stayId) ? existing.find((stay) => stay.id === row.stayId) : undefined;
    const fail = (code: AllocationIssue['code'], message: string, other?: { reservationId: string; reservationReference: string; during: DateRange }) => issues.push(problem(code, message, row, room, other));
    if (row.mode !== context.reservation.mode) { fail('MEMBER_INVALID', '分房方式与订单不一致，请刷新订单。'); continue; }
    if (!validRange(row.during) || !contains(context.reservation.during, row.during)) { fail('DATE_OUTSIDE_RESERVATION', '分房日期必须是订单日期内的非空区间。'); continue; }
    if (!room || room.archived) { fail('ROOM_NOT_AVAILABLE', '房间已归档或不存在，请刷新后改选。'); continue; }
    if (room.kind !== 'GUEST') { fail('UTILITY_NOT_LODGING', '辅助房不能安排住宿。'); continue; }
    if (room.version !== row.roomVersion) { fail('STALE_VERSION', '房间资料已更新，请刷新后核对。'); continue; }
    const rowMembers: AllocationMember[] = [];
    if (row.mode === 'PERSON') {
      const seen = new Set<string>();
      if (row.memberIds.length === 0) fail('MEMBER_INVALID', '按人分房必须选择至少一位成员。');
      for (const memberId of row.memberIds) {
        const member = members.get(memberId);
        if (!member || member.status !== 'ACTIVE' || member.gender === null) { fail('MEMBER_INVALID', '请补全成员性别并核对名单状态。'); continue; }
        if (seen.has(memberId)) fail('MEMBER_ALREADY_ASSIGNED', '同一分房行重复选择了成员。');
        seen.add(memberId); rowMembers.push(member);
        if (member.during && !contains(member.during, row.during)) fail('DATE_OUTSIDE_RESERVATION', '分房日期超出该成员的计划日期。');
      }
    }
    const genders = new Set(rowMembers.map((member) => member.gender));
    if (genders.size > 1) fail('ALLOCATION_GENDER', '男女不能同住一间，夫妻和家属也需分别安排。');
    const gender = row.mode === 'ROOM_BLOCK' ? row.gender : rowMembers[0]?.gender;
    if (!gender) { if (issues.length === start) fail('MEMBER_INVALID', '请先选择成员并补全性别。'); continue; }
    if (room.genderPolicy !== 'ANY' && room.genderPolicy !== gender) fail('ALLOCATION_GENDER', room.genderPolicy === 'FEMALE' ? '这是女众房，请为男众选择其他房间。' : '这是男众房，请为女众选择其他房间。');
    for (const closure of room.closures) if (overlaps(row.during, closure.during)) {
      // No free-text reason echo: it may originate from older stored operational data.
      issues.push({ ...problem('ALLOCATION_CLOSED', `${closure.during.from} 至 ${closure.during.to} 房间停用，请选择其他房间。`, row, room), during: closure.during });
    }
    const prior = existing.filter((stay) => stay.id !== unchanged?.id && stay.roomId === room.id && overlaps(stay.during, row.during));
    const proposed = resolved.filter((stay) => stay.roomId === room.id && overlaps(stay.during, row.during));
    for (const stay of prior) {
      if (stay.gender !== gender) fail('ALLOCATION_GENDER', '这段日期已有另一性别的住宿安排，男女不能同住一间。', stay);
      if (row.allocationMode === 'EXCLUSIVE' || stay.allocationMode === 'EXCLUSIVE') fail('ALLOCATION_CONFLICT', '这段日期已有包房或其他住宿安排，请刷新后改选。', stay);
    }
    for (const stay of proposed) {
      if (stay.gender !== gender) fail('ALLOCATION_GENDER', '本方案同房日期重叠的成员性别不一致。');
      if (row.allocationMode === 'EXCLUSIVE' || stay.allocationMode === 'EXCLUSIVE') fail('ALLOCATION_CONFLICT', '本方案有重叠的包房安排，请调整房间或日期。');
    }
    for (const member of rowMembers) {
      for (const hold of context.personHolds) if (hold.personId === member.personId && !replacements.has(hold.stayId) && hold.stayId !== unchanged?.id && overlaps(hold.during, row.during)) fail('PERSON_STAY_CONFLICT', '此客档在这段日期已有住宿安排，请核对相关订单。', hold);
      for (const stay of existing) if (stay.id !== unchanged?.id && overlaps(stay.during, row.during) && stay.bedAssignments.some((assignment) => assignment.personId === member.personId)) {
        fail(stay.reservationId === context.reservation.id ? 'MEMBER_ALREADY_ASSIGNED' : 'PERSON_STAY_CONFLICT', '此客档在这段日期已有住宿安排。', stay);
      }
      if (resolved.some((stay) => overlaps(stay.during, row.during) && stay.bedAssignments.some((assignment) => assignment.personId === member.personId))) fail('MEMBER_ALREADY_ASSIGNED', '本方案重复安排了同一位客档，请核对名单。');
    }
    if (new Set(rowMembers.map((member) => member.personId)).size !== rowMembers.length) fail('MEMBER_ALREADY_ASSIGNED', '不同名单行关联同一客档，不能在同一晚重复安排。');
    const occupied = new Set([...prior.flatMap((stay) => [...stay.heldBedIds]), ...proposed.flatMap((stay) => stay.heldBedIds)]);
    const bedIds = [...new Set(room.bedIds)].sort();
    const free = bedIds.filter((bedId) => !occupied.has(bedId));
    if (bedIds.length === 0 || free.length < rowMembers.length || (row.allocationMode === 'EXCLUSIVE' && free.length !== bedIds.length)) fail('ALLOCATION_CAPACITY', '床位不够，请减少本房人数或选择其他房间。');
    if (unchanged && unchanged.bedAssignments.some((a) => !free.includes(a.bedId))) fail('ALLOCATION_CAPACITY', '原床位已不可用，请刷新核对。');
    if (issues.length !== start) continue;
    const bedAssignments = unchanged ? [...unchanged.bedAssignments] : rowMembers.map((member, index) => ({ memberId: member.id, personId: member.personId, bedId: free[index]! }));
    const heldBedIds = row.allocationMode === 'EXCLUSIVE' ? bedIds : bedAssignments.map((assignment) => assignment.bedId);
    resolved.push(row.mode === 'ROOM_BLOCK' ? { ...row, gender, heldBedIds, bedAssignments: [] } : { ...row, gender, heldBedIds, bedAssignments });
  }
  const assigned = new Set([...existing.filter((stay) => stay.reservationId === context.reservation.id).flatMap((stay) => stay.bedAssignments.map((assignment) => assignment.memberId)), ...resolved.flatMap((row) => row.bedAssignments.map((assignment) => assignment.memberId))]);
  return { allowed: issues.length === 0, placements: resolved, unassignedMemberIds: context.reservation.mode === 'ROOM_BLOCK' ? [] : context.members.filter((member) => member.status === 'ACTIVE' && !member.completed && !assigned.has(member.id)).map((member) => member.id), issues, warnings: [] };
}

/** Preferences are only ranking signals; all proposed placements use the same validator. */
export function generateAllocationProposal(context: AllocationContext, request: AllocationRecommendation, options: { policy?: 'REPLACE_RESERVED' | 'APPEND'; splitByGender?: boolean } = {}): AllocationPreviewResponse {
  const selected = request.memberIds.map((id) => context.members.find((member) => member.id === id));
  if (context.reservation.mode !== 'PERSON' || selected.length === 0 || new Set(request.memberIds).size !== request.memberIds.length || selected.some((member) => !member || !member.gender || member.status !== 'ACTIVE')) {
    const result = validateAllocation(context, [], options.policy); return { ...result, allowed: false, issues: [problem('MEMBER_INVALID', '请核对所选成员、性别和分房方式。')] };
  }
  const selectedMembers = (selected as AllocationMember[]).filter((member) => !member.completed);
  if (selectedMembers.length === 0) return validateAllocation(context, [], options.policy);
  const groups: AllocationMember[][] = [];
  if (request.strategy === 'ALL_TOGETHER') {
    if (options.splitByGender) for (const gender of ['MALE', 'FEMALE'] as const) { const group=selectedMembers.filter(member=>member.gender===gender); if (group.length) groups.push(group); }
    else groups.push(selectedMembers);
  }
  else if (request.strategy === 'EACH_PERSON') groups.push(...selectedMembers.map((member) => [member]));
  else {
    for (const gender of ['MALE', 'FEMALE'] as const) {
      const same = selectedMembers.filter((member) => member.gender === gender);
      const size = request.strategy === 'GROUP_SIZE' ? request.groupSize : Math.max(1, same.length);
      if (!size || size < 1 || (request.strategy === 'GROUP_SIZE' && size > 100)) return { ...validateAllocation(context, [], options.policy), allowed: false, issues: [problem('MEMBER_INVALID', '请填写每间安排人数。')] };
      for (let i = 0; i < same.length; i += size) groups.push(same.slice(i, i + size));
    }
  }
  const placements: AllocationPlacement[] = []; const failures: AllocationIssue[] = [];
  for (const group of groups) {
    const remaining = [...group];
    do {
      const initialSize = request.strategy === 'RECOMMENDED' ? Math.min(100, remaining.length) : remaining.length;
      let acceptedSize = 0; let rejection: AllocationIssue[] = [];
      const minimum = request.strategy === 'RECOMMENDED' ? 1 : initialSize;
      for (let size = initialSize; size >= minimum && acceptedSize === 0; size--) {
        const part = remaining.slice(0, size); if (!part[0]) break;
        const candidates = [...context.rooms].sort((a, b) => {
          const preferred = (room: AllocationRoomFact) => request.preferredRoomTypeId !== null && room.roomTypeId === request.preferredRoomTypeId ? 0 : 1;
          const matchingTags = (room: AllocationRoomFact) => request.preferredTags.filter((tag) => room.tags.includes(tag)).length;
          return preferred(a) - preferred(b) || Math.abs(a.bedIds.length - part.length) - Math.abs(b.bedIds.length - part.length) || matchingTags(b) - matchingTags(a) || a.number.localeCompare(b.number, 'zh-CN') || a.id.localeCompare(b.id);
        });
        for (const room of candidates) {
          const singleRoom = placements.length === 0 && part.length === selectedMembers.length;
          const row: AllocationPlacement = { clientId: part[0].id, mode: 'PERSON', roomId: room.id, roomVersion: room.version, during: request.during,
            allocationMode: request.allocationMode ?? (singleRoom || request.strategy === 'EACH_PERSON' ? 'EXCLUSIVE' : 'SHARED'), memberIds: part.map((member) => member.id) };
          const result = validateAllocation(context, [...placements, row], options.policy);
          if (result.allowed) { placements.push(row); acceptedSize = part.length; break; }
          if (rejection.length === 0) rejection = result.issues;
        }
      }
      if (acceptedSize === 0) {
        failures.push(...(rejection.length ? rejection : [problem('ALLOCATION_CAPACITY', '暂时没有足够的合适房间，名单已保留，可手动调整。')]));
        break;
      }
      remaining.splice(0, acceptedSize);
    } while (remaining.length > 0);
  }
  const result = validateAllocation(context, placements, options.policy);
  return { ...result, allowed: result.allowed && failures.length === 0, issues: [...result.issues, ...failures] };
}

/** Roster membership is not occupancy. Acknowledgment never creates person/bed holds. */
export function findRosterOverlapWarnings(context: Pick<AllocationContext, 'reservation' | 'members'>, facts: readonly RosterMembershipFact[], acknowledged: readonly string[] = []): ReservationWarning[] {
  const warnings = new Map<string, ReservationWarning>(); const acknowledgedSet = new Set(acknowledged);
  for (const member of context.members) for (const fact of facts) {
    const during = member.during ?? context.reservation.during;
    if (member.status !== 'ACTIVE' || member.personId !== fact.personId || fact.reservationId === context.reservation.id || !overlaps(during, fact.during) || (context.reservation.mode !== 'ROOM_BLOCK' && fact.mode !== 'ROOM_BLOCK')) continue;
    const id = `${member.id}:${fact.reservationId}:${fact.during.from}:${fact.during.to}`;
    warnings.set(id, { id, kind: 'ROSTER_OVERLAP', memberId: member.id, personId: member.personId, reservationId: fact.reservationId, reservationReference: fact.reservationReference,
      during: fact.during, message: '此客档还在同期订单名单中；名单不代表实际住宿，请核对后确认，可继续保留名单。', acknowledged: acknowledgedSet.has(id) });
  }
  return [...warnings.values()];
}
