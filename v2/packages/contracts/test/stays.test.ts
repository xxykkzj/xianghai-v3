import { describe, expect, it } from 'vitest';
import * as contracts from '../src/index.js';
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const occurrence = { kind: 'NOW' };
describe('stay contracts', () => {
  it('STAY-01 explicit selections reject empty or duplicate IDs', () => {
    expect(contracts.CheckInSchema).toBeDefined();
    const row = { scope: 'PEOPLE', stayId: id, expectedStayVersion: 1, occupantIds: [other] };
    expect(contracts.CheckInSchema.safeParse({ expectedVersion: 1, occurrence, selections: [row] }).success).toBe(true);
    expect(contracts.CheckInSchema.safeParse({ expectedVersion: 1, occurrence, selections: [{ ...row, occupantIds: [] }] }).success).toBe(false);
    expect(contracts.CheckInSchema.safeParse({ expectedVersion: 1, occurrence, selections: [row, row] }).success).toBe(false);
  });
  it('STAY-02 whole-room checkout releases capacity and person checkout may explicitly KEEP', () => {
    expect(contracts.CheckOutSchema).toBeDefined();
    const row = { scope: 'ROOM', stayId: id, expectedStayVersion: 1, returnCardIds: [], capacityDisposition: 'RELEASE' };
    expect(contracts.CheckOutSchema.safeParse({ expectedVersion: 1, occurrence, selections: [row] }).success).toBe(true);
    expect(contracts.CheckOutSchema.safeParse({ expectedVersion: 1, occurrence, selections: [{ ...row, capacityDisposition: 'KEEP' }] }).success).toBe(false);
    expect(contracts.CheckOutSchema.safeParse({ expectedVersion: 1, occurrence, selections: [{ ...row, scope: 'PEOPLE', occupantIds: [other], capacityDisposition: 'KEEP' }] }).success).toBe(true);
  });
  it('STAY-04 keeps ordinary moves and rejects a retired device preparation ID', () => {
    const move = { scope: 'ROOM', expectedVersion: 1, expectedStayVersion: 1, targetRoomId: id, targetStayId: other, targetRoomVersion: 1, allocationMode: 'EXCLUSIVE', reason: '合成换房', occurrence, targetManualCards: [] };
    expect(contracts.MoveStaySchema.safeParse(move).success).toBe(true);
    expect(contracts.MoveStaySchema.safeParse({ ...move, devicePreparationId: id }).success).toBe(false);
  });
  it('STAY-04 KEY-03 manual cards require confirmed physical facts and finite validity', () => {
    expect(contracts.ManualCardRegistrationSchema).toBeDefined();
    const card = { printedCardNumber: '31', validFrom: '2026-10-03T00:00:00+08:00', validUntil: '2026-10-05T11:00:00+08:00', issueKind: 'NEW', confirmedPrepared: true, replacesCardId: null };
    expect(contracts.ManualCardRegistrationSchema.safeParse(card).success).toBe(true);
    for (const patch of [{ confirmedPrepared: false }, { printedCardNumber: '' }, { validUntil: card.validFrom }, { validFrom: '2026-10-03T00:00:00' }]) expect(contracts.ManualCardRegistrationSchema.safeParse({ ...card, ...patch }).success).toBe(false);
  });
  it('STAY-05 INV-F unused stays compatible and backfill requires a safe reason', () => {
    expect(contracts.MarkStayUnusedSchema.parse({ expectedVersion: 1, reason: '合成更正' }).occurrence).toEqual(occurrence);
    expect(contracts.MarkStayUnusedSchema.safeParse({ expectedVersion: 1, reason: '合成更正', occurrence: { kind: 'BACKFILL', occurredAt: '2026-10-03T00:00:00Z', reason: '' } }).success).toBe(false);
    expect(contracts.MarkStayUnusedSchema.safeParse({ expectedVersion: 1, reason: '110101199001010011' }).success).toBe(false);
  });
  it('STAY-06 INV-D only historical ranges admit zero nights', () => {
    expect(contracts.StayHistoryRangeSchema).toBeDefined();
    expect(contracts.StayHistoryRangeSchema.safeParse({ from: '2026-10-03', to: '2026-10-03' }).success).toBe(true);
    expect(contracts.DateRangeSchema.safeParse({ from: '2026-10-03', to: '2026-10-03' }).success).toBe(false);
    expect(contracts.StayHistoryRangeSchema.safeParse({ from: '2026-10-04', to: '2026-10-03' }).success).toBe(false);
  });
  it('KEY-06 card expiry settings require valid local times and administrator capability', () => {
    expect(contracts.UpdateStaySettingsSchema).toBeDefined();
    const input = { expectedVersion: 1, cardExpiryLocalTime: null, reason: '合成失效时间变更' };
    expect(contracts.UpdateStaySettingsSchema.safeParse(input).success).toBe(true);
    expect(contracts.UpdateStaySettingsSchema.safeParse({ ...input, cardExpiryLocalTime: '24:00' }).success).toBe(false);
    expect(contracts.UpdateStaySettingsSchema.safeParse({ ...input, noShowEnabled: true }).success).toBe(false);
    expect(contracts.capabilitiesForRoles(['ADMIN'])).toContain('stay.settings.manage');
    expect(contracts.capabilitiesForRoles(['FRONT_DESK'])).not.toContain('stay.settings.manage');
  });
});

const legacyStay = {
  id, version: 1, roomId: other, roomNumber: '合成房', during: { from: '2026-10-03', to: '2026-10-03' },
  status: 'CHECKED_OUT', allocationMode: 'EXCLUSIVE', gender: 'MALE', memberIds: [], bedAssignments: [], heldBedIds: [],
  actualCheckInAt: '2026-10-03T00:00:00Z', actualCheckOutAt: '2026-10-03T01:00:00Z', cancellationEventId: null, emptyOn: '2026-10-03',
};

describe('STAY-06 strict historical projections', () => {
  const history = { ...legacyStay, buildingName: '合成东楼' };
  it('accepts legacy stays without a building and validates supplied building names', () => {
    expect(contracts.RoomStaySchema.parse(legacyStay)).toEqual(legacyStay);
    expect(contracts.RoomStaySchema.parse(history).buildingName).toBe('合成东楼');
    for (const buildingName of ['', '楼'.repeat(101), null]) {
      expect(contracts.RoomStaySchema.safeParse({ ...history, buildingName }).success).toBe(false);
    }
  });
  it('accepts anchored closed zero nights but rejects active or unanchored emptiness', () => {
    expect(contracts.RoomStaySchema.safeParse(history).success).toBe(true);
    expect(contracts.RoomStaySchema.safeParse({ ...history, status: 'IN_HOUSE' }).success).toBe(false);
    expect(contracts.RoomStaySchema.safeParse({ ...history, emptyOn: null }).success).toBe(false);
    expect(contracts.RoomStaySchema.safeParse({ ...history, emptyOn: '2026-10-04' }).success).toBe(false);
  });
});


it('STAY-09 INV-G a completed safe settings receipt differs from absence or an unvalidated success body', () => {
  expect(contracts.OperationReceiptSchema.safeParse({ state: 'NOT_FOUND' }).success).toBe(true);
  expect(contracts.OperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 200, body: { settings: { version: 1, cardExpiryLocalTime: null } } }).success).toBe(true);
  expect(contracts.OperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 200, body: { success: true } }).success).toBe(false);
  expect(contracts.OperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 409, body: { code: 'STAY_STATE_CONFLICT', message: '请刷新后核对。', requestId: 'synthetic-request' } }).success).toBe(true);
});

it('STAY-09 INV-G validates an actual expanded operation receipt including operation timestamps and pending cards', () => {
  const body = {
    reservation: { team:null, id, reference: 'SYNTHETIC-RECEIPT', version: 2, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during: { from: '2026-10-03', to: '2026-10-05' }, contact: null, referrer: null, remarks: '', status: 'ACTIVE', lastCancellationEventId: null, members: [], stays: [legacyStay], unassignedMemberIds: [], warnings: [] },
    operation: { id: other, type: 'CHECKED_OUT', occurredAt: '2026-10-03T01:00:00Z', recordedAt: '2026-10-03T02:00:00Z', affectedStayIds: [id], affectedOccupantIds: [], createdStayIds: [] },
    cleaningTasks: [{ id: other, roomId: id, status: 'PENDING', actionable: true }],
    pendingReturnCards: [{ id: other, stayId: id, roomId: id, state: 'LOST' }],
  };
  expect(contracts.StayOperationResponseSchema.safeParse(body).success).toBe(true);
  const parsed = contracts.OperationReceiptSchema.parse({ state: 'COMPLETED', status: 200, body });
  expect(parsed).toEqual({ state: 'COMPLETED', status: 200, body });
  expect(contracts.OperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 200, body: { ...body, pendingReturnCards: [{ ...body.pendingReturnCards[0], state: 'RETURNED' }] } }).success).toBe(false);
});

it('STAY-03 a refused extension identifies the conflicting order and dates without guest details', () => {
  const issue = { code: 'ALLOCATION_CONFLICT', message: '此日期已有住宿安排。', stayId: id, roomId: other, occupantIds: [], conflictingStayId: other, during: { from: '2026-10-04', to: '2026-10-06' }, reservationId: other, reservationReference: 'SYNTHETIC-ORDER-02' };
  expect(contracts.StayPreviewResponseSchema.safeParse({ allowed: false, issues: [issue], affectedStayIds: [id], affectedOccupantIds: [] }).success).toBe(true);
  expect(contracts.StayIssueSchema.safeParse({ ...issue, guestName: '不得泄漏的客名' }).success).toBe(false);
});
