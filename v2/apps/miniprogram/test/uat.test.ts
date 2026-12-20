import { expect, it } from 'vitest';
import { parseUatSettings, isUatOrigin } from '../src/uat/config.js';
import { createUatPlatform } from '../src/uat/platform.js';
import { MiniClient, type NativePlatform, type HttpInput } from '../src/core/runtime.js';
const key = '7a'.repeat(32);
function fakePlatform() {
  const values = new Map<string, string>(); const requests: HttpInput[] = []; let nativeLogins = 0;
  let response: { statusCode: number; data: unknown } = { statusCode: 200, data: { code: 'synthetic-one-use-code' } };
  const platform: NativePlatform = { login: async () => { nativeLogins++; throw new Error('Real wx.login must not run'); }, randomBytes: async () => new Uint8Array(16).fill(9), confirm: async () => true,
    storage: { get: name => values.get(name) ?? null, set: (name, value) => { values.set(name, value); }, remove: name => { values.delete(name); } },
    http: input => { requests.push(input); return { promise: Promise.resolve(response), cancel() {} }; } };
  return { platform, values, requests, nativeLogins: () => nativeLogins, setResponse: (value: typeof response) => { response = value; } };
}
it('IAM-03 UAT configuration reads only hmsUat and allows explicit private/loopback origins', () => {
  const input = { get appid(): never { throw new Error('AppID must not be accessed'); }, hmsUat: { baseUrl: 'http://192.168.8.12:4325', uatKey: key } };
  expect(parseUatSettings(input)).toEqual(input.hmsUat);
  for (const origin of ['http://127.0.0.1:4325', 'http://localhost:4325', 'https://10.0.0.2', 'http://172.16.0.1:4325', 'http://172.31.255.255', 'http://192.168.0.1']) expect(isUatOrigin(origin), origin).toBe(true);
});
it('IAM-03 UAT rejects public, credential-bearing, path/query/hash, ambiguous and malformed origins without echoing secrets', () => {
  for (const origin of ['http://8.8.8.8', 'https://example.test', 'http://172.32.0.1', 'http://user:pass@192.168.1.2', 'http://192.168.1.2/api', 'http://192.168.1.2?key=secret', 'http://192.168.1.2#secret', 'http://0300.0250.1.2', 'http://3232235778', 'http://192.168.1.2:0', 'http://192.168.1.2:65536', 'http://192.168.1.2\\@8.8.8.8', ' http://192.168.1.2', 'http://0.0.0.0']) expect(isUatOrigin(origin), origin).toBe(false);
  expect(() => parseUatSettings({ hmsUat: { baseUrl: 'http://192.168.1.2', uatKey: 'raw-secret', staffId: 'forbidden' } })).toThrow('UAT 配置无效');
});
it('IAM-03 UAT obtains one-use code with stable installation UUID and never calls wx.login or stores secrets', async () => {
  const p = fakePlatform(); const uat = createUatPlatform(p.platform, { baseUrl: 'http://192.168.8.12:4325', uatKey: key });
  expect(await uat.login()).toBe('synthetic-one-use-code'); expect(await uat.login()).toBe('synthetic-one-use-code');
  expect(p.nativeLogins()).toBe(0); expect(p.requests).toHaveLength(2); expect(p.requests[0]?.url).toBe('http://192.168.8.12:4325/api/mini-uat/code');
  const value = [...p.values.values()][0]; expect(value).toMatch(/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
  expect(p.requests[0]?.body).toEqual({ installationId: value }); expect(p.requests[1]?.body).toEqual(p.requests[0]?.body);
  expect(p.requests[0]?.headers).toMatchObject({ 'x-hms-mini-uat-key': key }); expect(p.requests[0]?.headers['Authorization']).toBeUndefined();
  expect([...p.values.values()]).toEqual([value]);
});
it('IAM-03 UAT storage failure refuses before code dispatch and malformed saved UUID is not reused', async () => {
  const p = fakePlatform(); p.platform.storage.set = () => { throw new Error('quota'); };
  await expect(createUatPlatform(p.platform, { baseUrl: 'http://127.0.0.1:4325', uatKey: key }).login()).rejects.toMatchObject({ code: 'RECOVERY_UNAVAILABLE' }); expect(p.requests).toHaveLength(0);
  p.platform.storage.get = () => 'not-an-installation'; await expect(createUatPlatform(p.platform, { baseUrl: 'http://127.0.0.1:4325', uatKey: key }).login()).rejects.toMatchObject({ code: 'RECOVERY_UNAVAILABLE' }); expect(p.requests).toHaveLength(0);
});
it('IAM-03 UAT HTTP rejection and malformed response remain explicit failures', async () => {
  const p = fakePlatform(); const uat = createUatPlatform(p.platform, { baseUrl: 'http://127.0.0.1:4325', uatKey: key });
  p.setResponse({ statusCode: 403, data: { code: 'UAT_ACCESS_DENIED', message: '合成验收访问凭据不正确。', requestId: 'synthetic' } });
  await expect(uat.login()).rejects.toMatchObject({ code: 'UAT_ACCESS_DENIED', status: 403 });
  p.setResponse({ statusCode: 200, data: { code: '', secret: 'must-not-echo' } }); await expect(uat.login()).rejects.toMatchObject({ code: 'RESPONSE_UNRECOGNIZED' });
});
it('IAM-05 default MiniClient continues refusing HTTP even when private LAN configuration exists', () => {
  const p = fakePlatform(); const api = new MiniClient(p.platform, 'http://192.168.8.12:4325'); expect(() => api.read('/api/mini/session', { parse: (value: unknown) => value })).toThrow(); expect(p.requests).toHaveLength(0);
});
