import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { DatabasePurpose } from '@hms/db/safety';
const accountSchema = z.strictObject({
  username: z.string().min(3).max(40).regex(/^[a-z0-9][a-z0-9._-]*$/u),
  staffId: z.uuid(), salt: z.string().regex(/^[a-f0-9]{32}$/u),
  hash: z.string().regex(/^[a-f0-9]{64}$/u), expiresAt: z.iso.datetime(),
});
const configurationSchema = z.strictObject({ version: z.literal(1), accounts: z.array(accountSchema).min(1).max(20) });
export type UatPasswordAccount = z.infer<typeof accountSchema>;
export type UatPasswordConfiguration = z.infer<typeof configurationSchema>;
export function validateUatPasswords(value: unknown, purpose: DatabasePurpose): UatPasswordConfiguration | undefined {
  if (value === undefined) return undefined;
  if (purpose === 'production') throw new Error('UAT_PASSWORD_FORBIDDEN_IN_PRODUCTION');
  const result = configurationSchema.safeParse(value);
  if (!result.success) throw new Error('UAT_PASSWORD_CONFIG_INVALID');
  const accounts = result.data.accounts;
  if (new Set(accounts.map(a => a.username)).size !== accounts.length || new Set(accounts.map(a => a.staffId)).size !== accounts.length) throw new Error('UAT_PASSWORD_CONFIG_INVALID');
  return result.data;
}
export async function readUatPasswords(path: string | undefined): Promise<unknown> {
  if (!path) return undefined;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 32768 || (info.mode & 0o077) !== 0) throw new Error();
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch { throw new Error('UAT_PASSWORD_FILE_INVALID'); }
}
export function passwordDigest(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, Buffer.from(salt, 'hex'), 32,
    { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}
export async function hashUatPassword(password: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await passwordDigest(password, salt)).toString('hex') };
}
export async function verifyUatPassword(password: string, account: UatPasswordAccount | undefined): Promise<boolean> {
  // Unknown names pay the same fixed KDF cost without growing attacker-controlled state.
  const actual = await passwordDigest(password, account?.salt ?? '0'.repeat(32));
  return timingSafeEqual(actual, Buffer.from(account?.hash ?? '0'.repeat(64), 'hex')) && account !== undefined;
}
