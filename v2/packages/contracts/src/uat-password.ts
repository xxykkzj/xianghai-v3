import { z } from 'zod';
export const UatPasswordConfigSchema = z.strictObject({ configured: z.boolean() });
export const UatPasswordLoginSchema = z.strictObject({
  username: z.string().min(3).max(40).regex(/^[a-z0-9][a-z0-9._-]*$/u),
  password: z.string().min(1).max(128),
});
