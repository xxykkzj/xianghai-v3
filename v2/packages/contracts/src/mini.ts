import { z } from 'zod';
import { MINI_CAPABILITIES } from './capabilities.js';
import { IdSchema, VersionSchema } from './inventory.js';
import { apiErrorSchema } from './errors.js';
import { TaskStaffSchema } from './housekeeping.js';

const TimestampSchema = z.iso.datetime({ offset: true });
const BearerTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
const InvitationCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const MINI_REAUTHENTICATE_MESSAGE = '本次登录凭据已发放，请重新微信登录。';
export const MiniSessionSchema = z.strictObject({
  scope: z.literal('MINIPROGRAM'), staff: TaskStaffSchema.extend({ status: z.literal('ACTIVE') }), bindingId: IdSchema,
  capabilities: z.array(z.enum(MINI_CAPABILITIES)).max(MINI_CAPABILITIES.length).refine(capabilities => new Set(capabilities).size === capabilities.length, '能力点不能重复。'),
  expiresAt: TimestampSchema,
});
export const MiniSessionResponseSchema = z.strictObject({ session: MiniSessionSchema });
export const MiniLoginRequestSchema = z.strictObject({ code: z.string().min(1).max(512) });
export const MiniLoginResponseSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('UNBOUND'), token: BearerTokenSchema, expiresAt: TimestampSchema }),
  z.strictObject({ state: z.literal('BOUND'), token: BearerTokenSchema, expiresAt: TimestampSchema, session: MiniSessionSchema }),
  z.strictObject({ state: z.literal('REAUTHENTICATE'), message: z.literal(MINI_REAUTHENTICATE_MESSAGE) }),
]);
export const MiniBindRequestSchema = z.strictObject({ invitationCode: InvitationCodeSchema });
export const MiniBindResponseSchema = z.strictObject({ bound: z.literal(true), bindingId: IdSchema, staff: TaskStaffSchema });
export const MiniLogoutSchema = z.strictObject({});
export const MiniLogoutResponseSchema = z.strictObject({ ok: z.literal(true) });
export const WechatBindingSchema = z.strictObject({ id: IdSchema, version: VersionSchema, staff: TaskStaffSchema, createdAt: TimestampSchema, revokedAt: TimestampSchema.nullable() });
export const WechatBindingResponseSchema = z.strictObject({ binding: WechatBindingSchema });
export const WechatBindingsResponseSchema = z.strictObject({ bindings: z.array(WechatBindingSchema).max(100) });
export const WechatInvitationSchema = z.strictObject({ id: IdSchema, staff: TaskStaffSchema, createdAt: TimestampSchema, expiresAt: TimestampSchema, state: z.enum(['ACTIVE', 'EXPIRED', 'CONSUMED', 'REVOKED']) });
export const WechatInvitationsResponseSchema = z.strictObject({ invitations: z.array(WechatInvitationSchema).max(100) });
export const WechatInvitationMetadataResponseSchema = z.strictObject({ invitation: WechatInvitationSchema });
export const CreateWechatInvitationSchema = z.strictObject({ staffId: IdSchema });
export const WechatInvitationResponseSchema = WechatInvitationMetadataResponseSchema.extend({ code: InvitationCodeSchema.nullable(), codeAvailable: z.boolean() })
  .refine(value => value.codeAvailable === (value.code !== null), '邀请码可用状态不一致。');
export const WechatInvitationSafeResponseSchema = WechatInvitationMetadataResponseSchema.extend({ code: z.null(), codeAvailable: z.literal(false) });
export const RevokeWechatInvitationSchema = z.strictObject({ confirmed: z.literal(true) });
export const RevokeWechatBindingSchema = z.strictObject({ expectedVersion: VersionSchema, confirmed: z.literal(true) });
export const WechatErrorSchema = apiErrorSchema.safeExtend({ details: z.strictObject({ invitationId: IdSchema.optional(), bindingId: IdSchema.optional(), staffId: IdSchema.optional() }).optional() });
export const WechatOperationReceiptSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('NOT_FOUND') }),
  z.strictObject({ state: z.literal('COMPLETED'), status: z.number().int().min(200).max(599), body: z.union([WechatInvitationSafeResponseSchema, WechatInvitationMetadataResponseSchema, WechatBindingResponseSchema, WechatErrorSchema]) }),
]);
export type MiniSession = z.infer<typeof MiniSessionSchema>;
export type MiniSessionResponse = z.infer<typeof MiniSessionResponseSchema>;
export type MiniLoginRequest = z.infer<typeof MiniLoginRequestSchema>;
export type MiniLoginResponse = z.infer<typeof MiniLoginResponseSchema>;
export type MiniBindRequest = z.infer<typeof MiniBindRequestSchema>;
export type MiniBindResponse = z.infer<typeof MiniBindResponseSchema>;
export type WechatBinding = z.infer<typeof WechatBindingSchema>;
export type WechatBindingResponse = z.infer<typeof WechatBindingResponseSchema>;
export type WechatBindingsResponse = z.infer<typeof WechatBindingsResponseSchema>;
export type WechatInvitation = z.infer<typeof WechatInvitationSchema>;
export type WechatInvitationsResponse = z.infer<typeof WechatInvitationsResponseSchema>;
export type CreateWechatInvitation = z.infer<typeof CreateWechatInvitationSchema>;
export type WechatInvitationResponse = z.infer<typeof WechatInvitationResponseSchema>;
export type WechatInvitationMetadataResponse = z.infer<typeof WechatInvitationMetadataResponseSchema>;
export type RevokeWechatInvitation = z.infer<typeof RevokeWechatInvitationSchema>;
export type RevokeWechatBinding = z.infer<typeof RevokeWechatBindingSchema>;
export type WechatOperationReceipt = z.infer<typeof WechatOperationReceiptSchema>;
