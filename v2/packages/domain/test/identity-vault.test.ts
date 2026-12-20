import { describe, expect, it } from 'vitest';
import { createIdentityVault } from '../src/server/index.js';

const encryptionKey = new Uint8Array(32).fill(11);
const hmacKey = new Uint8Array(32).fill(22);
const context = { personId: 'synthetic-person-a', documentType: 'PASSPORT' };
const syntheticNumber = 'SYNTHETIC-PASSPORT-0001';
const vault = () => createIdentityVault({ activeKeyVersion: 'test-v1', encryptionKeys: { 'test-v1': encryptionKey }, hmacKey });

describe('IDC-04 INV-K authenticated identity encryption foundation', () => {
  it('uses a random nonce for every write and round-trips only with the matching subject', () => {
    const service = vault();
    const first = service.encrypt(syntheticNumber, context);
    const second = service.encrypt(syntheticNumber, context);
    expect(first.algorithm).toBe('AES-256-GCM');
    expect(first.keyVersion).toBe('test-v1');
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(JSON.stringify(first)).not.toContain(syntheticNumber);
    expect(service.decrypt(first, context)).toBe(syntheticNumber);
    expect(() => service.decrypt(first, { ...context, personId: 'synthetic-person-b' })).toThrow('证件信息校验失败');
    expect(() => service.decrypt(first, { ...context, documentType: 'CN_ID' })).toThrow('证件信息校验失败');
  });
  it('rejects a modified authentication tag, key version, ciphertext and a different encryption key', () => {
    const service = vault();
    const encrypted = service.encrypt(syntheticNumber, context);
    expect(() => service.decrypt({ ...encrypted, tag: 'A'.repeat(22) }, context)).toThrow();
    expect(() => service.decrypt({ ...encrypted, keyVersion: 'missing' }, context)).toThrow();
    expect(() => service.decrypt({ ...encrypted, ciphertext: 'A'.repeat(encrypted.ciphertext.length) }, context)).toThrow();
    const wrong = createIdentityVault({ activeKeyVersion: 'test-v1', encryptionKeys: { 'test-v1': new Uint8Array(32).fill(33) }, hmacKey });
    expect(() => wrong.decrypt(encrypted, context)).toThrow('证件信息校验失败');
  });
  it('keeps fingerprints stable through encryption-key rotation and separate by document type', () => {
    const service = vault();
    const rotated = createIdentityVault({ activeKeyVersion: 'test-v2', encryptionKeys: { 'test-v1': encryptionKey, 'test-v2': new Uint8Array(32).fill(33) }, hmacKey });
    expect(rotated.decrypt(service.encrypt(syntheticNumber, context), context)).toBe(syntheticNumber);
    expect(rotated.encrypt(syntheticNumber, context).keyVersion).toBe('test-v2');
    expect(service.fingerprint('PASSPORT', syntheticNumber)).toBe(rotated.fingerprint('PASSPORT', syntheticNumber));
    expect(service.fingerprint('PASSPORT', syntheticNumber)).not.toBe(service.fingerprint('CN_ID', syntheticNumber));
    expect(service.fingerprint('PASSPORT', syntheticNumber)).not.toContain(syntheticNumber);
  });
  it('rejects missing or weak keys and prevents using the encryption key for HMAC', () => {
    expect(() => createIdentityVault({ activeKeyVersion: 'missing', encryptionKeys: {}, hmacKey })).toThrow();
    expect(() => createIdentityVault({ activeKeyVersion: 'test-v1', encryptionKeys: { 'test-v1': new Uint8Array(16) }, hmacKey })).toThrow();
    expect(() => createIdentityVault({ activeKeyVersion: 'test-v1', encryptionKeys: { 'test-v1': encryptionKey }, hmacKey: encryptionKey })).toThrow();
  });
});
