import { ConfirmRoomCardsClearedSchema, CardRiskConfirmationSchema, CardRiskSnapshotSchema } from './card-risk.js';
import { TeamMetadataInputSchema, TeamMetadataSchema } from './team-facts.js';
import { OccurrenceSchema, StayHistoryRangeSchema, StayOccupantSchema, StayCardSafetySchema, StayOperationSchema, CleaningTaskSummarySchema, PendingReturnCardSchema } from './stay-facts.js';
import { z } from 'zod';
import { containsSensitivePersonalText } from './privacy-text.js';
import { BusinessDateSchema, DateRangeSchema, GenderPolicySchema, IdSchema, VersionSchema } from './inventory.js';

export const PersonGenderSchema = z.enum(['MALE', 'FEMALE']);
export const DocumentTypeSchema = z.enum(['CN_ID', 'PASSPORT', 'HK_MACAO_PERMIT', 'TAIWAN_PERMIT']);
export const ReservationModeSchema = z.enum(['PERSON', 'ROOM_BLOCK']);
export const ReservationSourceSchema = z.enum(['DINGTALK', 'FRONT_DESK', 'WALK_IN', 'TEAM']);
export const ReservationStatusSchema = z.enum(['ACTIVE', 'PARTIALLY_CANCELLED', 'CANCELLED']);
export const MemberStatusSchema = z.enum(['ACTIVE', 'CANCELLED', 'REMOVED']);
export const StayStatusSchema = z.enum(['RESERVED', 'IN_HOUSE', 'CHECKED_OUT', 'CANCELLED', 'UNUSED', 'REPLACED', 'MOVED', 'NO_SHOW']);
export const AllocationModeSchema = z.enum(['EXCLUSIVE', 'SHARED']);
export const PERSONAL_TEXT_MESSAGE = '请勿在姓名、备注或原因中填写证件号或联系电话，请使用专用字段。';
export function personalText(max: number) {
  return z.string().trim().max(max).refine(value => !containsSensitivePersonalText(value), PERSONAL_TEXT_MESSAGE);
}
const TextSchema = personalText(2000);
const NameSchema = personalText(100).min(1);
export const PhoneSchema = z.string().trim().max(40).refine((value) => {
  if (value === '') return true;
  const digits = value.replace(/[^0-9]/g, '');
  return /^\+?[0-9() -]+$/.test(value) && digits.length >= 5 && digits.length <= 15;
}, '请填写有效联系电话（5至15位数字，可含区号、空格和连字符），不要在此填写证件号。');
export const ContactSchema = z.strictObject({ name: NameSchema, phone: PhoneSchema.nullable() });
export const IdentityDocumentSchema = z.strictObject({ type: DocumentTypeSchema, number: z.string().trim().min(1).max(64) });
export const DocumentActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('KEEP') }),
  z.strictObject({ action: z.literal('CLEAR') }),
  z.strictObject({ action: z.literal('SET'), type: DocumentTypeSchema, number: z.string().trim().min(1).max(64) }),
]);
export const ProtectedDocumentSchema = z.discriminatedUnion('protected', [
  z.strictObject({ protected: z.literal(false), type: z.null(), masked: z.null() }),
  z.strictObject({ protected: z.literal(true), type: DocumentTypeSchema, masked: z.string().min(1).max(64) }),
]).refine((document) => {
  if (!document.protected || document.masked === '[已隐藏]') return true;
  return document.type === 'CN_ID' ? /^\d{6}\*{8}\d{3}[\dX]$/.test(document.masked) : /^[A-Z0-9]{6}\*{1,22}[A-Z0-9]{4}$/.test(document.masked);
}, { message: '证件显示必须使用打码内容。', path: ['masked'] });
const DraftMemberFields = { id: IdSchema, personId: IdSchema.nullable(), name: personalText(100), gender: PersonGenderSchema.nullable(), phone: PhoneSchema.nullable() };
export const DraftMemberInputSchema = z.strictObject({ ...DraftMemberFields, document: DocumentActionSchema });
export const DraftMemberViewSchema = z.strictObject({ ...DraftMemberFields, document: ProtectedDocumentSchema });
const DraftFields = { team: TeamMetadataInputSchema.nullable().default(null), source: ReservationSourceSchema, mode: ReservationModeSchema, during: DateRangeSchema, contact: ContactSchema.nullable(), referrer: personalText(100).nullable(), remarks: TextSchema };
const uniqueIds = (members: readonly { id: string }[]) => new Set(members.map((member) => member.id)).size === members.length;
export const ReservationDraftInputSchema = z.strictObject({ ...DraftFields, members: z.array(DraftMemberInputSchema).max(500).refine(uniqueIds, '名单成员编号不能重复。') });
export const ReservationDraftViewSchema = z.strictObject({ ...DraftFields, members: z.array(DraftMemberViewSchema).max(500).refine(uniqueIds, '名单成员编号不能重复。') });
export const SaveReservationDraftSchema = z.strictObject({ expectedVersion: z.number().int().nonnegative(), payload: ReservationDraftInputSchema });
export const DraftResponseSchema = z.strictObject({ draft: z.strictObject({ id: IdSchema, version: VersionSchema, reservationId: IdSchema.nullable(), reservationVersion: VersionSchema.nullable(), payload: ReservationDraftViewSchema }) });
export const CreateReservationDraftFromReservationSchema = z.strictObject({ draftId: IdSchema, expectedVersion: VersionSchema });
export const CreateReservationSchema = z.strictObject({ draftId: IdSchema, draftVersion: VersionSchema });
export const UpdateReservationSchema = CreateReservationSchema.extend({ expectedVersion: VersionSchema });

export const ReservationWarningSchema = z.strictObject({
  id: z.string().min(1).max(200), kind: z.enum(['ROSTER_OVERLAP', 'POSSIBLE_DUPLICATE']), memberId: IdSchema,
  personId: IdSchema, reservationId: IdSchema.nullable(), reservationReference: z.string().max(100).nullable(),
  during: DateRangeSchema.nullable(), message: z.string().min(1).max(500), acknowledged: z.boolean(),
});
export const BlacklistMatchIdentitySchema = z.strictObject({ id: IdSchema, version:VersionSchema, kind:z.enum(['EXACT','POSSIBLE']) });
export const BlacklistMatchSchema = z.strictObject({ id: IdSchema, version:VersionSchema, kind: z.enum(['EXACT', 'POSSIBLE']), reason: z.string().min(1).max(500) });
export const ReservationMemberSchema = z.strictObject({
  id: IdSchema, personId: IdSchema, name: NameSchema, gender: PersonGenderSchema.nullable(), phone: PhoneSchema.nullable(),
  document: ProtectedDocumentSchema, status: MemberStatusSchema, blacklistMatches: z.array(BlacklistMatchSchema).max(100),
  blacklistCleared: z.boolean(),blacklistMatchCount:z.number().int().nonnegative(),blacklistMatchesComplete:z.boolean(), blacklistPersonVersion:VersionSchema, blacklistClearanceRequirement:z.enum(['NONE','STAFF','ADMIN']),
});
const PlacementFields = { clientId: IdSchema, stayId: IdSchema.optional(), roomId: IdSchema, roomVersion: VersionSchema, during: DateRangeSchema };
const MemberIdsSchema = z.array(IdSchema).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, '同一分房行不能重复安排成员。');
export const PersonPlacementSchema = z.strictObject({ ...PlacementFields, mode: z.literal('PERSON'), allocationMode: AllocationModeSchema, memberIds: MemberIdsSchema });
export const RoomBlockPlacementSchema = z.strictObject({ ...PlacementFields, mode: z.literal('ROOM_BLOCK'), allocationMode: z.literal('EXCLUSIVE'), gender: PersonGenderSchema });
export const AllocationPlacementSchema = z.discriminatedUnion('mode', [PersonPlacementSchema, RoomBlockPlacementSchema]);
const PlacementsSchema = z.array(AllocationPlacementSchema).max(500).refine((rows) => new Set(rows.map((row) => row.clientId)).size === rows.length, '分房行编号不能重复。');
export const AllocationPlanSchema = z.strictObject({ expectedVersion: VersionSchema, placements: PlacementsSchema });
export const AllocationCommitSchema = AllocationPlanSchema.extend({ cardRiskConfirmation: CardRiskConfirmationSchema.optional() });
export const AllocationPreviewSchema = AllocationPlanSchema;
export const AllocationIssueCodeSchema = z.enum(['ALLOCATION_CAPACITY', 'ALLOCATION_GENDER', 'ALLOCATION_CONFLICT', 'ALLOCATION_CLOSED', 'PERSON_STAY_CONFLICT', 'MEMBER_ALREADY_ASSIGNED', 'MEMBER_INVALID', 'ROOM_NOT_AVAILABLE', 'UTILITY_NOT_LODGING', 'STALE_VERSION', 'RESERVATION_STATE_CONFLICT', 'CARD_RETURN_REQUIRED', 'DATE_OUTSIDE_RESERVATION']);
export const AllocationIssueSchema = z.strictObject({
  code: AllocationIssueCodeSchema, message: z.string().min(1).max(500), clientId: IdSchema.nullable(), roomId: IdSchema.nullable(),
  roomNumber: z.string().max(40).nullable(), memberIds: z.array(IdSchema).max(500),
  reservationId: IdSchema.nullable(), reservationReference: z.string().max(100).nullable(), during: DateRangeSchema.nullable(),
});
export const AllocationConflictDetailsSchema = z.strictObject({ issues: z.array(AllocationIssueSchema).max(2000) });
export const BedAssignmentSchema = z.strictObject({ memberId: IdSchema, personId: IdSchema, bedId: IdSchema });
const ResolvedFields = { gender: PersonGenderSchema, bedAssignments: z.array(BedAssignmentSchema).max(100), heldBedIds: z.array(IdSchema).max(100) };
export const ResolvedPlacementSchema = z.discriminatedUnion('mode', [
  PersonPlacementSchema.extend(ResolvedFields),
  RoomBlockPlacementSchema.extend({ ...ResolvedFields, bedAssignments: z.array(BedAssignmentSchema).length(0) }),
]);
export const AllocationPreviewResponseSchema = z.strictObject({
  allowed: z.boolean(), placements: z.array(ResolvedPlacementSchema).max(500), unassignedMemberIds: z.array(IdSchema).max(500),
  cardRisk: CardRiskSnapshotSchema.nullable().optional(), issues: z.array(AllocationIssueSchema).max(2000), warnings: z.array(ReservationWarningSchema).max(2000),
});
export const AllocationStrategySchema = z.enum(['EACH_PERSON', 'ALL_TOGETHER', 'GROUP_SIZE', 'RECOMMENDED']);
export const AllocationRecommendationSchema = z.strictObject({
  expectedVersion: VersionSchema, strategy: AllocationStrategySchema, memberIds: z.array(IdSchema).min(1).max(500),
  during: DateRangeSchema, groupSize: z.number().int().min(1).max(100).optional(),
  allocationMode: AllocationModeSchema.optional(), preferredRoomTypeId: IdSchema.nullable(), preferredTags: z.array(z.string().min(1).max(30)).max(20),
}).refine((request) => request.strategy !== 'GROUP_SIZE' || request.groupSize !== undefined, { message: '请填写每间安排人数。', path: ['groupSize'] });
export const RoomStaySchema = z.strictObject({
  id: IdSchema, version: VersionSchema, roomId: IdSchema, roomNumber: z.string().min(1).max(40), during: StayHistoryRangeSchema,
  status: StayStatusSchema, allocationMode: AllocationModeSchema, gender: PersonGenderSchema,
  memberIds: z.array(IdSchema).max(100), bedAssignments: z.array(BedAssignmentSchema).max(100), heldBedIds: z.array(IdSchema).max(100),
  actualCheckInAt: z.iso.datetime({ offset: true }).nullable(), actualCheckOutAt: z.iso.datetime({ offset: true }).nullable(),
  cancellationEventId: IdSchema.nullable(),
  originalDuring: DateRangeSchema.nullable().optional(), emptyOn: BusinessDateSchema.nullable().optional(),
  occupants: z.array(StayOccupantSchema).optional(), capacityRetained: z.boolean().optional(),
  previousStayId: IdSchema.nullable().optional(), nextStayIds: z.array(IdSchema).optional(), cardSafety: StayCardSafetySchema.optional(),
}).refine((stay) => stay.during.from !== stay.during.to || (!['RESERVED', 'IN_HOUSE'].includes(stay.status) && stay.emptyOn === stay.during.from), { message: '零晚历史必须已结束并保留对应业务日期；有效住宿区间不能为空。', path: ['during'] });
export const ReservationApprovalSchema = z.strictObject({
  inboxId: IdSchema, instanceReference: personalText(200).min(1), sourceState: z.enum(['UNKNOWN','RUNNING','AGREED','REFUSED','REVOKED']),
  revokedAt: z.iso.datetime({ offset: true }).nullable(), approvalLink: z.url().max(2000).refine(value => new URL(value).protocol === 'https:', '审批链接必须使用 HTTPS。').nullable(),
});
const ReservationFields = { approval: ReservationApprovalSchema.nullable().optional(), id: IdSchema, reference: z.string().min(1).max(100), version: VersionSchema, ...DraftFields, team: TeamMetadataSchema.nullable().default(null), status: ReservationStatusSchema, lastCancellationEventId: IdSchema.nullable() };
export const ReservationSchema = z.strictObject({
  migrationRoomDemands: z.array(z.strictObject({ id: IdSchema, roomTypeId: IdSchema, roomTypeName: z.string(), during: DateRangeSchema, roomCount: z.number().int().positive(), gender: PersonGenderSchema.nullable(), state: z.enum(['UNALLOCATED','ALLOCATED','CANCELLED']), version: VersionSchema })).optional(),
  ...ReservationFields, members: z.array(ReservationMemberSchema).max(500), stays: z.array(RoomStaySchema),
  unassignedMemberIds: z.array(IdSchema).max(500), warnings: z.array(ReservationWarningSchema).max(2000),
});
export const ReservationResponseSchema = z.strictObject({ walkInSummary:z.strictObject({checkedInCount:z.number().int().nonnegative(),pendingBlacklistCount:z.number().int().nonnegative()}).optional(),reservation: ReservationSchema, operation: StayOperationSchema.optional(), cleaningTasks: z.array(CleaningTaskSummarySchema).optional(), pendingReturnCards: z.array(PendingReturnCardSchema).optional() });
export const StayOperationReceiptBodySchema = ReservationResponseSchema.extend({ operation: StayOperationSchema, cleaningTasks: z.array(CleaningTaskSummarySchema), pendingReturnCards: z.array(PendingReturnCardSchema) });
export const ReservationsResponseSchema = z.strictObject({ reservations: z.array(z.strictObject({
  ...ReservationFields, memberCount: z.number().int().min(0).max(500), unassignedCount: z.number().int().min(0).max(500),
})).max(200), nextCursor: z.string().max(200).nullable() });
export const AllocationResponseSchema = ReservationResponseSchema;
export const WalkInSchema = CreateReservationSchema.extend({ placements: PlacementsSchema, cardRiskConfirmation: CardRiskConfirmationSchema.optional() });
export const CancelReservationSchema = z.strictObject({ expectedVersion: VersionSchema, reason: personalText(500).min(1) });
export const RestoreReservationSchema = z.strictObject({ expectedVersion: VersionSchema, cancellationEventId: IdSchema });
export const MarkStayUnusedSchema = CancelReservationSchema.extend({ confirmRoomCardsCleared: ConfirmRoomCardsClearedSchema, expectedStayVersion: VersionSchema.optional(), occurrence: OccurrenceSchema.default({ kind: 'NOW' }) });
export const AcknowledgeWarningsSchema = z.strictObject({ expectedVersion: VersionSchema, warningIds: z.array(z.string().min(1).max(200)).min(1).max(2000) });
export const BlacklistClearanceSchema = z.strictObject({ expectedVersion: VersionSchema, expectedPersonVersion:VersionSchema, expectedMatches:z.array(BlacklistMatchIdentitySchema).min(1).max(100).refine(rows=>new Set(rows.map(row=>row.id)).size===rows.length,'匹配条目不能重复。'), reason: personalText(500).min(1) });
export const AllocationRoomSchema = z.strictObject({ id: IdSchema, version: VersionSchema, number: z.string(), kind: z.enum(['GUEST', 'UTILITY']), genderPolicy: GenderPolicySchema, bedIds: z.array(IdSchema), roomTypeId: IdSchema.nullable(), tags: z.array(z.string()) });
export type ReservationMode = z.infer<typeof ReservationModeSchema>;
export type PersonGender = z.infer<typeof PersonGenderSchema>;
export type IdentityDocument = z.infer<typeof IdentityDocumentSchema>;
export type DocumentAction = z.infer<typeof DocumentActionSchema>;
export type ProtectedDocument = z.infer<typeof ProtectedDocumentSchema>;
export type DraftMemberInput = z.infer<typeof DraftMemberInputSchema>;
export type ReservationDraftInput = z.input<typeof ReservationDraftInputSchema>;
export type ReservationDraftView = z.infer<typeof ReservationDraftViewSchema>;
export type AllocationPlacement = z.infer<typeof AllocationPlacementSchema>;
export type ResolvedPlacement = z.infer<typeof ResolvedPlacementSchema>;
export type AllocationIssue = z.infer<typeof AllocationIssueSchema>;
export type AllocationPreviewResponse = z.infer<typeof AllocationPreviewResponseSchema>;
export type AllocationRecommendation = z.infer<typeof AllocationRecommendationSchema>;
export type ReservationWarning = z.infer<typeof ReservationWarningSchema>;
export type Reservation = z.infer<typeof ReservationSchema>;
export type RoomStay = z.infer<typeof RoomStaySchema>;
export type AllocationRoom = z.infer<typeof AllocationRoomSchema>;

export type DocumentType = z.infer<typeof DocumentTypeSchema>;
