import { z } from 'zod';
import { ROLES, roleSchema, CAPABILITIES, capabilitySchema } from './capabilities.js';
const rolesSchema = z.array(roleSchema).max(ROLES.length).refine(
  (roles) => new Set(roles).size === roles.length,
  { message: '岗位不能重复。' },
).meta({ uniqueItems: true, description: '当前有效岗位；不允许重复岗位。' });

const staffIdSchema = z.string().min(1).max(128);
const staffNameSchema = z.string().min(1).max(100);
export const staffStatusSchema = z.enum(['ACTIVE', 'DISABLED']);
export const sessionSchema = z.strictObject({
  staff: z.strictObject({ id: staffIdSchema, name: staffNameSchema, status: staffStatusSchema }),
  roles: rolesSchema,
  capabilities: z.array(capabilitySchema).max(CAPABILITIES.length),
  csrfToken: z.string().min(32).max(256),
  accountSetup: z.strictObject({ profileCompleted: z.boolean(), mustChangePassword: z.boolean() }).optional(),
});
export type SessionDto = z.infer<typeof sessionSchema>;

export const staffRoleMutationSchema = z.strictObject({ roles: rolesSchema, enabled: z.boolean() });
export type StaffRoleMutation = z.infer<typeof staffRoleMutationSchema>;
export const staffSummarySchema = z.strictObject({
  id: staffIdSchema, name: staffNameSchema, enabled: z.boolean(), roles: rolesSchema,
});
export type StaffSummary = z.infer<typeof staffSummarySchema>;
export const staffListSchema = z.strictObject({ staff: z.array(staffSummarySchema) });
export const staffAccessSchema = z.strictObject({ staff: staffSummarySchema });
