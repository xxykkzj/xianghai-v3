import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { hashUatPassword, validateUatPasswords, verifyUatPassword } from './uat-password-config.js';
describe('IAM-01 UAT password configuration', () => {
  it('is disabled by default, production forbidden, malformed config fails without secret content', () => {
    expect(validateUatPasswords(undefined, 'production')).toBeUndefined();
    expect(() => validateUatPasswords({ secret: 'synthetic-private-value' }, 'production')).toThrow('UAT_PASSWORD_FORBIDDEN_IN_PRODUCTION');
    expect(() => validateUatPasswords({ secret: 'synthetic-private-value' }, 'uat')).toThrow(/^UAT_PASSWORD_CONFIG_INVALID$/u);
  });
  it('uses unique salts and fixed scrypt; wrong and unknown passwords fail', async () => {
    const one = await hashUatPassword('synthetic-only-password'), two = await hashUatPassword('synthetic-only-password');
    expect(one.salt).not.toBe(two.salt); expect(one.hash).not.toBe(two.hash);
    const account = { ...one, username: 'synthetic-admin', staffId: randomUUID(), expiresAt: '2099-01-01T00:00:00.000Z' };
    expect(await verifyUatPassword('synthetic-only-password', account)).toBe(true);
    expect(await verifyUatPassword('wrong', account)).toBe(false);
    expect(await verifyUatPassword('synthetic-only-password', undefined)).toBe(false);
    expect(() => validateUatPasswords({ version: 1, accounts: [account, account] }, 'uat')).toThrow('UAT_PASSWORD_CONFIG_INVALID');
  });
});
