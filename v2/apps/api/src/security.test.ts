import { describe, expect, it } from 'vitest';
import { requestHash, validIdempotencyKey } from './security.js';
describe('INV-G canonical idempotency boundary', () => {
  it('same semantic object is stable; ordered arrays and different content remain distinct', () => {
    expect(requestHash({ b: [1, 2], a: true })).toBe(requestHash({ a: true, b: [1, 2] }));
    expect(requestHash({ a: [1, 2] })).not.toBe(requestHash({ a: [2, 1] }));
    expect(requestHash({ name: '合成测试甲' })).toMatch(/^[a-f0-9]{64}$/u);
    expect(requestHash({ a: true })).not.toBe(requestHash({ a: false }));
  });
  it('accepts bounded opaque operation IDs and rejects ambiguous or unbounded headers', () => {
    expect(validIdempotencyKey('operation-1234')).toBe(true);
    for (const value of [undefined, '', 'short', 'has space key', 'a'.repeat(201), ['operation-1234']]) {
      expect(validIdempotencyKey(value)).toBe(false);
    }
  });
});
