import { z } from 'zod';
import { roleSchema } from './capabilities.js';
export const AccountUsernameSchema = z.string().trim().toLowerCase().min(3).max(40).regex(/^[a-z0-9][a-z0-9._-]*$/u);
export const AccountPasswordSchema = z.string().min(12).max(128).refine(v => passwordByteLength(v) <= 256, '密码过长。');
// Shared contracts run in browsers and mini-programs without Node Buffer.
function passwordByteLength(value: string) { return [...value].reduce((length,char)=>length+((char.codePointAt(0)??0)<128?1:(char.codePointAt(0)??0)<2048?2:(char.codePointAt(0)??0)<65536?3:4),0); }
export const AccountNameSchema = z.string().trim().min(1).max(40).refine(v => !/[\u0000-\u001f\u007f]/u.test(v));
export function accountNameKey(value: string) { return value.normalize('NFKC').trim().replace(/(?:师兄)+$/u, '').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US'); }
export const AccountLoginSchema = z.strictObject({ username: AccountUsernameSchema, password: z.string().min(1).max(128) });
export const AccountCreateSchema = z.strictObject({ username: AccountUsernameSchema, password: AccountPasswordSchema, name: AccountNameSchema,
  staffId: z.uuid().optional(), roles: z.array(roleSchema).max(3).refine(v => new Set(v).size === v.length) });
export const AccountProfileMutationSchema = z.strictObject({ name: AccountNameSchema });
export const AccountPasswordMutationSchema = z.strictObject({ currentPassword: z.string().min(1).max(128), newPassword: AccountPasswordSchema });
export const AccountAdminPasswordSchema = z.strictObject({ password: AccountPasswordSchema });
export const AccountProfileSchema = z.strictObject({ staffId: z.uuid(), username: z.string().nullable(), name: z.string(),
  roles: z.array(roleSchema), profileCompleted: z.boolean(), mustChangePassword: z.boolean(), hasPassword: z.boolean() });
export const AccountListSchema = z.strictObject({ accounts: z.array(z.strictObject({ staffId: z.uuid(), username: z.string(), name: z.string(), enabled: z.boolean(), mustChangePassword: z.boolean(), roles: z.array(roleSchema) })) });
export const AccountSessionsSchema = z.strictObject({ sessions: z.array(z.strictObject({ id: z.uuid(), audience: z.enum(['WEB','MINIPROGRAM']), current: z.boolean(), createdAt: z.iso.datetime(), expiresAt: z.iso.datetime() })) });
export const AccountConfigSchema = z.strictObject({ configured: z.boolean() });
export const AccountOkSchema = z.strictObject({ ok: z.literal(true) });
