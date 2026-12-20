import { describe, expect, it } from 'vitest';
import { CreateRoomSchema, UpdateBedsSchema, PositionSchema, RoomSummarySchema, DateRangeSchema, capabilitiesForRoles, RoomStateSchema, ConflictDetailsSchema } from '../src/index.js';
const id = '00000000-0000-4000-8000-000000000001';

describe('INV-01 INV-02 INV-03 INV-04 strict inventory contracts', () => {
  it('rejects invalid map bounds, impossible dates and empty closure periods', () => {
    expect(PositionSchema.safeParse({ x: 0.9, y: 0, width: 0.2, height: 0.5 }).success).toBe(false);
    expect(DateRangeSchema.safeParse({ from: '0000-01-01', to: '2026-03-02' }).success).toBe(false);
    expect(DateRangeSchema.safeParse({ from: '2026-02-30', to: '2026-03-02' }).success).toBe(false);
    expect(DateRangeSchema.safeParse({ from: '2026-10-02', to: '2026-10-02' }).success).toBe(false);
  });
  it('accepts stable bed IDs and new labels but rejects duplicate bed IDs or labels', () => {
    expect(UpdateBedsSchema.parse({ expectedVersion: 1, beds: [{ id, label: '新床号' }, { label: '2号床' }] }).beds).toHaveLength(2);
    expect(UpdateBedsSchema.safeParse({ expectedVersion: 1, beds: [{ id, label: '1' }, { id, label: '2' }] }).success).toBe(false);
    expect(UpdateBedsSchema.safeParse({ expectedVersion: 1, beds: [{ label: ' 1 ' }, { label: '1' }] }).success).toBe(false);
  });
  it('requires room type for guest rooms, never allows setting writable status, and rejects beds in utility rooms', () => {
    const room = { buildingId: id, floorId: id, number: '001', roomTypeId: id, kind: 'GUEST', tags: [], position: null, lockCode: null, genderPolicyOverride: null };
    expect(CreateRoomSchema.parse(room).number).toBe('001');
    expect(CreateRoomSchema.safeParse({ ...room, roomTypeId: null }).success).toBe(false);
    expect(CreateRoomSchema.safeParse({ ...room, status: 'AVAILABLE' }).success).toBe(false);
    expect(CreateRoomSchema.safeParse({ ...room, kind: 'UTILITY', bedCount: 2 }).success).toBe(false);
  });
  it('IAM-02 HOUSEKEEPING summary cannot contain lock codes or reservation data', () => {
    const state = RoomStateSchema.parse({ baseState: 'AVAILABLE', needsVerification: false, verificationReasons: [], people: 0, occupiedBeds: 0, heldBeds: 0, unknownReason: null });
    const summary = { id, version: 1, archived: false, buildingId: id, floorId: id, roomTypeId: id, number: '001', kind: 'GUEST', tags: [], position: null, bedCount: 2, state };
    expect(RoomSummarySchema.safeParse(summary).success).toBe(true);
    for (const extra of [{ lockCode: 'synthetic-lock' }, { reservationId: id }, { people: [{ name: '合成住客' }] }]) expect(RoomSummarySchema.safeParse({ ...summary, ...extra }).success).toBe(false);
    expect(capabilitiesForRoles(['HOUSEKEEPING'])).not.toContain('rooms.detail.read');
    expect(capabilitiesForRoles(['FRONT_DESK'])).not.toContain('inventory.manage');
  });
  it('INV-03 conflict details preserve an open actual occupancy without inventing a checkout date', () => {
    expect(ConflictDetailsSchema.parse({ roomId: id, roomNumber: '001', conflicts: [{ reservationId: id, reservationNumber: '合成订单', from: '2026-10-01', to: null, reason: '尚未退房' }] }).conflicts[0]?.to).toBeNull();
  });
});
