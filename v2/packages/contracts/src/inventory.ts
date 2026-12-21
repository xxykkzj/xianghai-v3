import { z } from 'zod';
import { containsSensitivePersonalText } from './privacy-text.js';

export const IdSchema = z.uuid();
export const VersionSchema = z.number().int().positive();
export const BusinessDateSchema = z.iso.date().refine((date) => !date.startsWith('0000-'), '业务日期年份必须大于零。');
export const DateRangeSchema = z.strictObject({ from: BusinessDateSchema, to: BusinessDateSchema })
  .refine(({ from, to }) => from < to, { message: '结束日期必须晚于开始日期。', path: ['to'] });
export const GenderPolicySchema = z.enum(['MALE', 'FEMALE', 'ANY']);
export const RoomKindSchema = z.enum(['GUEST', 'UTILITY']);
export const KeyModeSchema = z.enum(['NONE', 'MANUAL', 'DEVICE']);
export const ClosureTypeSchema = z.enum(['MAINTENANCE', 'RESERVED', 'OTHER']);
export type GenderPolicy = z.infer<typeof GenderPolicySchema>;
export type RoomKind = z.infer<typeof RoomKindSchema>;
export const INVENTORY_PRIVACY_MESSAGE = '房源资料请勿填写身份证号或联系电话，请使用专用客档功能。';
function inventoryHumanText(max: number) {
  return z.string().trim().min(1).max(max).refine(value => !containsSensitivePersonalText(value), INVENTORY_PRIVACY_MESSAGE).meta({ description: INVENTORY_PRIVACY_MESSAGE });
}
const NameSchema = inventoryHumanText(100);
const RoomNumberSchema = inventoryHumanText(40);
const ReasonSchema = inventoryHumanText(500);
const BedCountSchema = z.number().int().min(1).max(100);
const TagsSchema = z.array(inventoryHumanText(30)).max(20)
  .refine((tags) => new Set(tags).size === tags.length, '标签不能重复。');
export const PositionSchema = z.strictObject({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  width: z.number().positive().max(1), height: z.number().positive().max(1),
}).refine((p) => p.x + p.width <= 1 && p.y + p.height <= 1, '房间位置不能超出平面图。');
export const PlanAssetSchema = z.strictObject({ id: IdSchema, width: z.number().int().positive().max(8192), height: z.number().int().positive().max(8192) });
const EntityFields = { id: IdSchema, version: VersionSchema, archived: z.boolean() };
export const BuildingSchema = z.strictObject({ ...EntityFields, name: NameSchema, keyMode: KeyModeSchema });
export const FloorSchema = z.strictObject({ ...EntityFields, buildingId: IdSchema, name: NameSchema, sortOrder: z.number().int().min(-1000).max(1000), planAsset: PlanAssetSchema.nullable() });
export const RoomTypeSchema = z.strictObject({
  ...EntityFields, name: NameSchema, defaultBedCount: BedCountSchema,
  genderPolicy: GenderPolicySchema, referencePriceCents: z.number().int().min(0).max(2147483647).nullable(),
});
export const VerificationReasonSchema = z.strictObject({ code: z.string().min(1).max(100), message: z.string().min(1).max(300) });
export const RoomStateSchema = z.strictObject({
  baseState: z.enum(['CLOSED', 'IN_HOUSE', 'NEEDS_CLEANING', 'HELD', 'AVAILABLE', 'NON_GUEST']),
  needsVerification: z.boolean(), verificationReasons: z.array(VerificationReasonSchema).max(100),
  people: z.number().int().nonnegative().nullable(), occupiedBeds: z.number().int().nonnegative().nullable(),
  heldBeds: z.number().int().nonnegative(), unknownReason: z.string().min(1).max(300).nullable(),
});
export type RoomState = z.infer<typeof RoomStateSchema>;
const RoomFields = {
  ...EntityFields, buildingId: IdSchema, floorId: IdSchema, number: RoomNumberSchema,
  roomTypeId: IdSchema.nullable(), kind: RoomKindSchema, tags: TagsSchema,
  position: PositionSchema.nullable(), bedCount: z.number().int().min(0).max(100), state: RoomStateSchema,
};
/** Safe for HOUSEKEEPING: no guest, reservation, lock code or raw operational facts. */
export const RoomSummarySchema = z.strictObject({ ...RoomFields, effectiveGenderPolicy: GenderPolicySchema.optional() });
export const RoomOptionsResponseSchema = z.strictObject({
  rooms: z.array(z.strictObject({
    roomId: IdSchema, roomNumber: RoomNumberSchema, buildingName: NameSchema, genderPolicy: GenderPolicySchema,
    state: RoomStateSchema.pick({ baseState: true, needsVerification: true }),
  })),
});
export const BedSchema = z.strictObject({ id: IdSchema, label: NameSchema });
export const ClosureSchema = z.strictObject({
  id: IdSchema, roomId: IdSchema, version: VersionSchema, during: DateRangeSchema, type: ClosureTypeSchema,
  reason: ReasonSchema, active: z.boolean(), cancelReason: ReasonSchema.nullable(),
});
export const RoomCurrentSchema = z.strictObject({
  stays: z.array(z.strictObject({
    id: IdSchema, departureOn: BusinessDateSchema.nullable(), teamName: z.string(), occupants: z.array(z.string()),
    batch: z.strictObject({
      id: IdSchema, recipientName: z.string(), expiresOn: BusinessDateSchema,
      cardCount: z.number().int().positive(), returnedCount: z.number().int().nonnegative(),
      issuedAt: z.iso.datetime(), rooms: z.array(z.string()),
    }).nullable(),
  })),
  cleaning: z.strictObject({
    id: IdSchema, status: z.enum(['PENDING', 'IN_PROGRESS']), assignee: z.string().nullable(),
  }).nullable(),
});
export type RoomCurrent = z.infer<typeof RoomCurrentSchema>;
export const RoomDetailSchema = z.strictObject({
  ...RoomFields, beds: z.array(BedSchema).max(100), lockCode: z.string().min(1).max(100).nullable(),
  genderPolicyOverride: GenderPolicySchema.nullable(), effectiveGenderPolicy: GenderPolicySchema,
  closures: z.array(ClosureSchema), current: RoomCurrentSchema.optional(),
});
export const BuildingResponseSchema = z.strictObject({ building: BuildingSchema });
export const BuildingsResponseSchema = z.strictObject({
  buildings: z.array(BuildingSchema.extend({ firstRoomFloorId: IdSchema.nullable().optional() })),
});
export const FloorResponseSchema = z.strictObject({ floor: FloorSchema });
export const FloorsResponseSchema = z.strictObject({ floors: z.array(FloorSchema) });
export const RoomTypeResponseSchema = z.strictObject({ roomType: RoomTypeSchema });
export const RoomTypesResponseSchema = z.strictObject({ roomTypes: z.array(RoomTypeSchema) });
export const RoomResponseSchema = z.strictObject({ room: RoomDetailSchema });
export const FloorTotalsSchema = z.strictObject({
  rooms: z.number().int().nonnegative(), utilityRooms: z.number().int().nonnegative(), beds: z.number().int().nonnegative(),
  people: z.number().int().nonnegative().nullable(), occupiedBeds: z.number().int().nonnegative().nullable(),
  heldBeds: z.number().int().nonnegative(), unknownPeopleRooms: z.number().int().nonnegative(),
  knownPeople: z.number().int().nonnegative(), knownOccupiedBeds: z.number().int().nonnegative(), unknownOccupiedBedRooms: z.number().int().nonnegative(),
  closed: z.number().int().nonnegative(), inHouse: z.number().int().nonnegative(), needsCleaning: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(), available: z.number().int().nonnegative(), needsVerification: z.number().int().nonnegative(),
});
export const FloorRoomsResponseSchema = z.strictObject({
  floor: FloorSchema, query: z.strictObject({ floorId: IdSchema, businessDate: BusinessDateSchema }),
  generatedAt: z.iso.datetime({ offset: true }), rooms: z.array(RoomSummarySchema), totals: FloorTotalsSchema,
});
const BuildingInput = { name: NameSchema, keyMode: KeyModeSchema };
export const CreateBuildingSchema = z.strictObject(BuildingInput);
export const UpdateBuildingSchema = z.strictObject({ ...BuildingInput, expectedVersion: VersionSchema });
const FloorInput = { buildingId: IdSchema, name: NameSchema, sortOrder: z.number().int().min(-1000).max(1000) };
export const CreateFloorSchema = z.strictObject(FloorInput);
export const UpdateFloorSchema = z.strictObject({ ...FloorInput, expectedVersion: VersionSchema });
const RoomTypeInput = { name: NameSchema, defaultBedCount: BedCountSchema, genderPolicy: GenderPolicySchema, referencePriceCents: z.number().int().min(0).max(2147483647).nullable() };
export const CreateRoomTypeSchema = z.strictObject(RoomTypeInput);
export const UpdateRoomTypeSchema = z.strictObject({ ...RoomTypeInput, expectedVersion: VersionSchema });
const RoomInput = {
  buildingId: IdSchema, floorId: IdSchema, number: RoomNumberSchema, roomTypeId: IdSchema.nullable(), kind: RoomKindSchema,
  tags: TagsSchema, position: PositionSchema.nullable(), lockCode: z.string().trim().min(1).max(100).nullable(),
  genderPolicyOverride: GenderPolicySchema.nullable(),
};
const requireRoomType = (room: { kind: RoomKind; roomTypeId: string | null }) => room.kind !== 'GUEST' || room.roomTypeId !== null;
export const CreateRoomSchema = z.strictObject({ ...RoomInput, bedCount: BedCountSchema.optional() })
  .refine(requireRoomType, { message: '客房必须选择房型。', path: ['roomTypeId'] })
  .refine((room) => room.kind !== 'UTILITY' || room.bedCount === undefined, { message: '辅助房不能设置床位。', path: ['bedCount'] });
export const UpdateRoomSchema = z.strictObject({ ...RoomInput, expectedVersion: VersionSchema })
  .refine(requireRoomType, { message: '客房必须选择房型。', path: ['roomTypeId'] });
export const UpdateBedsSchema = z.strictObject({ expectedVersion: VersionSchema, beds: z.array(z.strictObject({ id: IdSchema.optional(), label: NameSchema })).max(100) })
  .refine(({ beds }) => new Set(beds.map((bed) => bed.label)).size === beds.length, { message: '床号不能重复。', path: ['beds'] })
  .refine(({ beds }) => { const ids = beds.flatMap((bed) => bed.id ? [bed.id] : []); return new Set(ids).size === ids.length; }, { message: '床位不能重复。', path: ['beds'] });
export const ArchiveSchema = z.strictObject({ expectedVersion: VersionSchema });
export const ClosureInputSchema = z.strictObject({ expectedVersion: VersionSchema, during: DateRangeSchema, type: ClosureTypeSchema, reason: ReasonSchema });
export const CancelClosureSchema = z.strictObject({ expectedVersion: VersionSchema, reason: ReasonSchema });
export const ClosureResponseSchema = z.strictObject({ closure: ClosureSchema, roomVersion: VersionSchema });
export const ConflictSchema = z.strictObject({ reservationId: IdSchema, reservationNumber: z.string().min(1).max(100), from: BusinessDateSchema, to: BusinessDateSchema.nullable(), reason: z.string().min(1).max(300) });
export const ConflictDetailsSchema = z.strictObject({ roomId: IdSchema, roomNumber: RoomNumberSchema, conflicts: z.array(ConflictSchema) });
export const ClosurePreviewResponseSchema = z.strictObject({ allowed: z.boolean(), roomId: IdSchema, roomNumber: RoomNumberSchema, expectedVersion: VersionSchema, conflicts: z.array(ConflictSchema) });
export const UploadFileSchema = z.strictObject({ filename: z.string().min(1).max(150), contentBase64: z.string().min(4).max(2796204) });
export const UploadPlanSchema = UploadFileSchema.extend({ expectedVersion: VersionSchema });
export const ImportRowErrorSchema = z.strictObject({ rowNumber: z.number().int().nonnegative(), column: z.string().min(1).max(100), code: z.string().min(1).max(100), message: z.string().min(1).max(500) });
export const ImportErrorsSchema = z.strictObject({ errors: z.array(ImportRowErrorSchema) });
export const InventoryImportRowSchema = z.strictObject({
  rowNumber: z.number().int().min(2), buildingName: NameSchema, floorName: NameSchema, roomTypeName: NameSchema.nullable(),
  number: RoomNumberSchema, kind: RoomKindSchema, bedCount: BedCountSchema.nullable(), genderPolicyOverride: GenderPolicySchema.nullable(),
  lockCode: z.string().trim().min(1).max(100).nullable(), tags: TagsSchema, position: PositionSchema.nullable(),
});
export const ImportPreviewResponseSchema = z.strictObject({
  batchId: IdSchema, contentHash: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.iso.datetime({ offset: true }),
  rows: z.array(InventoryImportRowSchema).max(2000), errors: z.array(ImportRowErrorSchema), canCommit: z.boolean(),
});
export const ImportCommitSchema = z.strictObject({ contentHash: z.string().regex(/^[a-f0-9]{64}$/) });
export const ImportCommitResponseSchema = z.strictObject({ batchId: IdSchema, createdCount: z.number().int().nonnegative(), roomIds: z.array(IdSchema).max(2000) });
export type Building = z.infer<typeof BuildingSchema>;
export type Floor = z.infer<typeof FloorSchema>;
export type RoomType = z.infer<typeof RoomTypeSchema>;
export type RoomSummary = z.infer<typeof RoomSummarySchema>;
export type RoomDetail = z.infer<typeof RoomDetailSchema>;
export type FloorTotals = z.infer<typeof FloorTotalsSchema>;
export type ImportRowError = z.infer<typeof ImportRowErrorSchema>;
export type InventoryImportRow = z.infer<typeof InventoryImportRowSchema>;
