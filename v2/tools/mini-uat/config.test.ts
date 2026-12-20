import { describe, expect, it } from 'vitest';
import { assertMiniUatConfiguration, canonicalPath, isLocalPeer, allowRequest } from './config.js';
const local = ['127.0.0.1', '::1', '192.168.12.34'];
const valid = { mode: 'synthetic-mini-uat', host: '192.168.12.34', uatKey: 'a'.repeat(64), markerToken: 'b'.repeat(64), developmentKey: 'c'.repeat(64) };
describe('HK-02 IAM-05 C3 isolated Mini UAT boundary', () => {
  it('accepts an explicit local NIC or loopback and only the synthetic mode', () => {
    expect(() => assertMiniUatConfiguration(valid, local, 'development')).not.toThrow();
    expect(() => assertMiniUatConfiguration({ ...valid, host: '127.0.0.1' }, local, 'test')).not.toThrow();
    expect(() => assertMiniUatConfiguration({ ...valid, mode: 'production' }, local, 'development')).toThrow();
    expect(() => assertMiniUatConfiguration(valid, local, 'production')).toThrow();
  });
  it.each(['0.0.0.0', '::', 'localhost', 'example.com', '8.8.8.8', '192.168.12.35', '172.32.0.1', '169.254.1.2', '192.168.001.1'])('rejects unowned, ambiguous or public listener %s', host => {
    expect(() => assertMiniUatConfiguration({ ...valid, host }, local, 'development')).toThrow();
  });
  it('does not accept an AppID, marker or session key as the dedicated access key', () => {
    for (const key of ['', 'wx-synthetic-app-id', valid.markerToken, valid.developmentKey]) expect(() => assertMiniUatConfiguration({ ...valid, uatKey: key }, local, 'development')).toThrow();
  });
  it.each(['/api/mini/../dev/login', '/api/mini/%2e%2e/dev/login', '/api/%6dini/tasks', '/api/mini%2f../dev/login', '//api/mini/tasks', '/api/mini\\..\\dev/login', 'http://127.0.0.1/api/mini/tasks'])('rejects raw encoded/dot/absolute route %s before proxying', path => {
    expect(() => canonicalPath(path)).toThrow();
  });
  it('gates every web route by actual socket address, not Origin or a forwarded address', () => {
    expect(canonicalPath('/api/mini/tasks?floorId=abc')).toBe('/api/mini/tasks');
    expect(isLocalPeer('::ffff:192.168.12.34', local)).toBe(true);
    expect(isLocalPeer('192.168.12.35', local)).toBe(false);
    expect(allowRequest('/api/dev/login', '192.168.12.35', local)).toBe(false);
    expect(allowRequest('/api/tasks', '192.168.12.35', local)).toBe(false);
    expect(allowRequest('/api/mini/tasks', '192.168.12.35', local)).toBe(true);
    expect(allowRequest('/api/mini-uat/code', '192.168.12.35', local)).toBe(true);
    expect(allowRequest('/api/mini/tasks', '8.8.8.8', local)).toBe(false);
    expect(allowRequest('/api/dev/login', '192.168.12.34', local)).toBe(true);
  });
});
