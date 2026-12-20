import { describe, expect, it } from 'vitest';
import { businessDateAt, parseBusinessDate, maskIdentityNumber, maskPhone, redactSensitive, redactSensitiveText } from '../src/index.js';

describe('INV-D Beijing business dates', () => {
  it('changes business day at 16:00 UTC, independently of the host timezone', () => {
    expect(businessDateAt('2026-10-02T15:59:59.999Z')).toBe('2026-10-02');
    expect(businessDateAt('2026-10-02T16:00:00.000Z')).toBe('2026-10-03');
    expect(businessDateAt('2026-12-31T16:00:00Z')).toBe('2027-01-01');
    expect(businessDateAt('2024-02-28T16:00:00Z')).toBe('2024-02-29');
    expect(businessDateAt(new Date('2026-10-02T00:00:00+08:00'))).toBe('2026-10-02');
  });
  it('rejects impossible dates and timestamps without an explicit timezone', () => {
    expect(parseBusinessDate('2024-02-29')).toBe('2024-02-29');
    for (const value of ['2025-02-29', '2026-04-31', '2026-13-01', '2026-1-01', '0000-01-01']) {
      expect(() => parseBusinessDate(value)).toThrow();
    }
    for (const value of ['2026-10-02', '2026-10-02T12:00:00', '2026-02-30T00:00:00Z', 'invalid']) {
      expect(() => businessDateAt(value)).toThrow();
    }
    expect(() => businessDateAt(new Date(Number.NaN))).toThrow();
  });
});

describe('IDC-04 OPS-01 OPS-04 privacy boundaries', () => {
  it('masks synthetic identity and phone values, including short values', () => {
    expect(maskIdentityNumber('000000000000000000')).toBe('000000********0000');
    expect(maskIdentityNumber('short')).toBe('[已隐藏]');
    expect(maskPhone('00000000000')).toBe('000****0000');
    expect(maskPhone('1234')).toBe('[已隐藏]');
  });
  it('redacts nested sensitive keys and embedded number patterns without mutating input', () => {
    const input = { person: { name: '合成客人', identityNumber: 'SYNTHETIC-ID-ABC', phone: '00000000000' },
      password: 'synthetic-password', authorization: 'Bearer synthetic-token',
      records: [{ detail: '证件 000000000000000000，电话 00000000000' }], count: 2 };
    const result = redactSensitive(input);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SYNTHETIC-ID-ABC');
    expect(serialized).not.toContain('synthetic-password');
    expect(serialized).not.toContain('synthetic-token');
    expect(serialized).not.toContain('000000000000000000');
    expect(serialized).not.toContain('00000000000');
    expect(input.person.identityNumber).toBe('SYNTHETIC-ID-ABC');
    expect(serialized).toContain('合成客人');
  });
  it('does not execute object getters while sanitizing operational data', () => {
    const input = Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('must not execute'); } });
    expect(redactSensitive(input)).toEqual({ value: '[已隐藏]' });
  });
  it('does not leak error messages, cyclic objects or secret buffers', () => {
    const circular: { self?: unknown } = {}; circular.self = circular;
    expect(() => JSON.stringify(redactSensitive(circular))).not.toThrow();
    expect(JSON.stringify(redactSensitive(new Error('private synthetic material')))).not.toContain('private synthetic material');
    expect(redactSensitive(new Uint8Array([11, 22, 33]))).toBe('[已隐藏]');
  });
});

describe('OPS-04 connection URI userinfo redaction', () => {
  it.each(['postgres', 'postgresql', 'mysql', 'redis', 'rediss', 'mongodb+srv', 'amqps', 'https'])(
    'removes encoded synthetic credentials from %s error text without losing the diagnostic host', (scheme) => {
      const user = encodeURIComponent('SYNTHETIC_USER@example');
      const password = encodeURIComponent('SYNTHETIC_PASSWORD:#/@');
      const text = `Connection refused: ${scheme}://${user}:${password}@127.0.0.1:5432/hms_test_synthetic`;
      const safe = redactSensitiveText(text);
      expect(safe.includes(user)).toBe(false);
      expect(safe.includes(password)).toBe(false);
      expect(safe === `Connection refused: ${scheme}://[已隐藏]@127.0.0.1:5432/hms_test_synthetic`).toBe(true);
    },
  );
  it('hides username-only userinfo and a raw at-sign inside a synthetic password', () => {
    const usernameOnly = redactSensitiveText('postgresql://SYNTHETIC_USER@localhost/hms_test_synthetic');
    const rawAtSign = redactSensitiveText('postgres://SYNTHETIC_USER:SYNTHETIC@PASSWORD@localhost/hms_test_synthetic');
    expect(usernameOnly === 'postgresql://[已隐藏]@localhost/hms_test_synthetic').toBe(true);
    expect(rawAtSign === 'postgres://[已隐藏]@localhost/hms_test_synthetic').toBe(true);
  });
  it('does not mistake an at-sign in a path or query for URI userinfo', () => {
    const text = 'https://localhost/path/a@b?contact=c@d';
    expect(redactSensitiveText(text)).toBe(text);
  });
});
