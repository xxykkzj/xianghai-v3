import { expect, type Page } from '@playwright/test';
import { ApiErrorSchema, BuildingResponseSchema, CardRiskSnapshotSchema, DraftResponseSchema, FloorResponseSchema, KeyCardsResponseSchema, ReservationResponseSchema, RoomResponseSchema, RoomTypeResponseSchema, SessionResponseSchema, StayOperationResponseSchema, TaskResponseSchema, TeamCategoryResponseSchema, type Reservation } from '@hms/contracts';

export function riskDay(offset = 0) { return new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10); }
export async function riskWrite(page: Page, path: string, data: object, method: 'POST' | 'PUT' = 'POST') {
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  return page.request.fetch('/api' + path, { method, data, headers: { origin: 'http://127.0.0.1:5173', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() } });
}
export async function riskWriteOk(page: Page, path: string, data: object, method: 'POST' | 'PUT' = 'POST'): Promise<unknown> {
  const response = await riskWrite(page, path, data, method), body: unknown = await response.json();
  expect(response.ok(), path + ': ' + response.status() + ' ' + (ApiErrorSchema.safeParse(body).success ? ApiErrorSchema.parse(body).code : '')).toBe(true);
  return body;
}
export async function acknowledgeSetupRisk(page: Page, path: string, data: object) {
  const rejected = await riskWrite(page, path, data);
  expect(rejected.status()).toBe(409);
  const error = ApiErrorSchema.parse(await rejected.json()); expect(error.code).toBe('CARD_RISK_CONFIRMATION_REQUIRED');
  const risk = CardRiskSnapshotSchema.parse(error.details?.['cardRisk']);
  return riskWriteOk(page, path, { ...data, cardRiskConfirmation: { snapshot: risk.snapshot, confirmed: true } });
}
export async function riskLatest(page: Page, id: string) { return ReservationResponseSchema.parse(await (await page.request.get('/api/reservations/' + id)).json()).reservation; }
export async function riskCards(page: Page, reservationId: string) { return KeyCardsResponseSchema.parse(await (await page.request.get('/api/key-cards?reservationId=' + reservationId)).json()).cards; }
export async function riskDraft(page: Page, source: 'FRONT_DESK' | 'TEAM' = 'FRONT_DESK') {
  const draftId = crypto.randomUUID();
  const team = source === 'TEAM' ? { name: '合成旧卡核对团队', categoryId: TeamCategoryResponseSchema.parse(await riskWriteOk(page, '/team-categories', { name: '合成风险类' + draftId.slice(0, 8) })).category.id } : null;
  const memberId = crypto.randomUUID();
  return DraftResponseSchema.parse(await riskWriteOk(page, '/reservation-drafts/' + draftId, { expectedVersion: 0, payload: {
    source, mode: source === 'TEAM' ? 'ROOM_BLOCK' : 'PERSON', team, during: { from: riskDay(), to: riskDay(3) }, contact: null, referrer: null, remarks: '合成房卡风险流程',
    members: [{ id: memberId, personId: null, name: '合成风险访客', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }],
  } }, 'PUT')).draft;
}
export async function riskOrder(page: Page, source: 'FRONT_DESK' | 'TEAM' = 'FRONT_DESK') {
  const draft = await riskDraft(page, source);
  return ReservationResponseSchema.parse(await riskWriteOk(page, '/reservations', { draftId: draft.id, draftVersion: draft.version })).reservation;
}
export async function riskPlacement(page: Page, reservation: Reservation, roomId: string) {
  const room = RoomResponseSchema.parse(await (await page.request.get('/api/rooms/' + roomId)).json()).room;
  return { expectedVersion: reservation.version, placements: [{ clientId: crypto.randomUUID(), roomId, roomVersion: room.version, during: reservation.during, mode: 'PERSON', allocationMode: 'EXCLUSIVE', memberIds: reservation.members.map(member => member.id) }] };
}
export async function riskSetup(page: Page, printedCardNumber: string) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const building = BuildingResponseSchema.parse(await riskWriteOk(page, '/buildings', { name: '合成风险楼' + suffix, keyMode: 'MANUAL' })).building;
  const floor = FloorResponseSchema.parse(await riskWriteOk(page, '/floors', { buildingId: building.id, name: '合成核对层', sortOrder: 1 })).floor;
  const type = RoomTypeResponseSchema.parse(await riskWriteOk(page, '/room-types', { name: '合成风险型' + suffix, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
  const rooms = [];
  for (const number of ['合成旧卡房', '合成干净房']) rooms.push(RoomResponseSchema.parse(await riskWriteOk(page, '/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number, bedCount: 1, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room);
  const old = await riskOrder(page), room = rooms[0]!;
  let current = ReservationResponseSchema.parse(await riskWriteOk(page, '/reservations/' + old.id + '/allocation/commit', await riskPlacement(page, old, room.id))).reservation;
  const stayId = current.stays[0]!.id;
  current = StayOperationResponseSchema.parse(await riskWriteOk(page, '/reservations/' + old.id + '/stays/' + stayId + '/manual-cards', { expectedVersion: current.version, expectedStayVersion: current.stays[0]!.version, cards: [{ printedCardNumber, issueKind: 'NEW', validFrom: riskDay() + 'T00:00:00+08:00', validUntil: riskDay(5) + 'T12:00:00+08:00', confirmedPrepared: true, replacesCardId: null }], occurrence: { kind: 'NOW' } })).reservation;
  current = StayOperationResponseSchema.parse(await riskWriteOk(page, '/reservations/' + old.id + '/stays/check-in', { expectedVersion: current.version, selections: [{ scope: 'ROOM', stayId, expectedStayVersion: current.stays[0]!.version }], occurrence: { kind: 'NOW' } })).reservation;
  const departed = StayOperationResponseSchema.parse(await riskWriteOk(page, '/reservations/' + old.id + '/stays/check-out', { expectedVersion: current.version, selections: [{ scope: 'ROOM', stayId, expectedStayVersion: current.stays[0]!.version, returnCardIds: [], capacityDisposition: 'RELEASE' }], occurrence: { kind: 'NOW' } }));
  expect(departed.cleaningTasks).toHaveLength(1);
  const taskId = departed.cleaningTasks[0]!.id;
  const task = TaskResponseSchema.parse(await (await page.request.get('/api/tasks/' + taskId)).json()).task;
  const done = TaskResponseSchema.parse(await riskWriteOk(page, '/tasks/' + taskId + '/complete', { expectedVersion: task.version, confirmed: true }));
  expect(done.task.status).toBe('DONE');
  await riskWriteOk(page, '/buildings/' + building.id, { name: building.name, keyMode: 'NONE', expectedVersion: building.version }, 'PUT');
  const card = (await riskCards(page, old.id))[0]!;
  expect(card).toMatchObject({ state: 'ISSUED', printedCardNumber: 'NO.' + printedCardNumber });
  expect(card.returnRequiredAt).not.toBeNull();
  return { rooms, old, card };
}
