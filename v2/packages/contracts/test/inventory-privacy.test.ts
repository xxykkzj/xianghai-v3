import { describe, expect, it } from 'vitest';
import { CreateBuildingSchema, CreateFloorSchema, CreateRoomTypeSchema, CreateRoomSchema, UpdateBedsSchema, ClosureInputSchema, CancelClosureSchema, InventoryImportRowSchema, UploadFileSchema } from '../src/index.js';
const id = '00000000-0000-4000-8000-000000000001';
const syntheticPhone = `138${'0'.repeat(8)}`;
const syntheticIdentity = `00000020000101${'0'.repeat(3)}X`;
const expectedMessage = '房源资料请勿填写身份证号或联系电话，请使用专用客档功能。';
const room = { buildingId: id, floorId: id, roomTypeId: id, number: '001', kind: 'GUEST', tags: [], position: null, lockCode: null, genderPolicyOverride: null };

describe('INV-01 INV-02 INV-03 human inventory fields reject accidental personal identifiers', () => {
  it('rejects full synthetic mobile/identity values in every human-editable catalog and reason field', () => {
    for (const value of [syntheticPhone, `联系电话+86${syntheticPhone}`, '１３８－００００－００００', '138 0000 0000', `证件${syntheticIdentity}`, [...syntheticIdentity].join('-'), `床位-${syntheticIdentity.toLowerCase()}`]) {
      const results = [
        CreateBuildingSchema.safeParse({ name: value, keyMode: 'MANUAL' }),
        CreateFloorSchema.safeParse({ name: value, buildingId: id, sortOrder: 1 }),
        CreateRoomTypeSchema.safeParse({ name: value, defaultBedCount: 2, genderPolicy: 'ANY', referencePriceCents: null }),
        CreateRoomSchema.safeParse({ ...room, number: value }),
        CreateRoomSchema.safeParse({ ...room, tags: [value] }),
        UpdateBedsSchema.safeParse({ expectedVersion: 1, beds: [{ id, label: value }] }),
        ClosureInputSchema.safeParse({ expectedVersion: 1, during: { from: '2026-10-02', to: '2026-10-03' }, type: 'MAINTENANCE', reason: value }),
        CancelClosureSchema.safeParse({ expectedVersion: 1, reason: value }),
      ];
      for (const result of results) {
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error.issues.map((issue) => issue.message)).toContain(expectedMessage);
      }
    }
  });
  it('applies the same rule to each normalized import human field before preview storage', () => {
    const row = { rowNumber: 2, buildingName: '合成楼', floorName: '一层', roomTypeName: '合成房型', number: '001', kind: 'GUEST', bedCount: null, genderPolicyOverride: null, lockCode: null, tags: [], position: null };
    for (const key of ['buildingName', 'floorName', 'roomTypeName', 'number'] as const) {
      expect(InventoryImportRowSchema.safeParse({ ...row, [key]: syntheticPhone }).success).toBe(false);
    }
    expect(InventoryImportRowSchema.safeParse({ ...row, tags: [syntheticIdentity] }).success).toBe(false);
  });
  it('preserves machine identifiers, base64, normal room names and masked references', () => {
    expect(CreateRoomSchema.safeParse({ ...room, number: 'A-1001', tags: ['合成编号', '138****0000'], lockCode: syntheticIdentity }).success).toBe(true);
    expect(UploadFileSchema.safeParse({ filename: '合成模板.xlsx', contentBase64: Buffer.from(syntheticPhone).toString('base64') }).success).toBe(true);
  });
});
