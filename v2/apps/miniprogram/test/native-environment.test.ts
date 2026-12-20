import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { NativeAuth } from '../src/core/auth.js';
type NativeApp = { globalData: { services: { auth: NativeAuth } } };
const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
let folder = ''; const code = new Map<string, string>();
beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'hms-mini-build-test-'));
  const config = path.join(folder, 'synthetic-private.json');
  await writeFile(config, JSON.stringify({ hmsUat: { baseUrl: 'http://192.168.8.12:4325', uatKey: '9c'.repeat(32) } }));
  for (const profile of ['production', 'uat']) {
    const output = path.join(folder, profile);
    await exec(process.execPath, ['build.mjs', '--test-output', output, ...(profile === 'uat' ? ['--uat', '--config', config] : [])], { cwd: root, env: { ...process.env, V2_MINI_API_BASE_URL: 'https://synthetic.example.test' } });
    code.set(profile, await readFile(path.join(output, 'app.js'), 'utf8'));
  }
});
afterAll(async () => { if (folder) await rm(folder, { recursive: true, force: true }); });
for (const { profile, mode } of ['production', 'uat'].flatMap(profile => ['deny-dynamic', 'function-stub'].map(mode => ({ profile, mode })))) {
it(`IAM-03 native bundle parses login/bind/errors without generated functions: ${profile} ${mode}`, async () => {
  let app: NativeApp | undefined; let requests = 0; let nativeLogins = 0; let badResponse = false; let forbidden = false;
  const stored = new Map<string, string>();
  const session = { scope: 'MINIPROGRAM', staff: { id: '00000000-0000-4000-8000-000000000003', name: '合成保洁', status: 'ACTIVE' }, bindingId: '00000000-0000-4000-8000-000000000009', capabilities: ['tasks.read'], expiresAt: '2026-10-04T01:00:00.000Z' };
  const scope = {
    App: (value: NativeApp) => { app = value; },
    wx: {
      login: (options: { success(value: { code: string }): void }) => { nativeLogins++; options.success({ code: 'synthetic-vm-code' }); },
      getRandomValues: (options: { success(value: { randomValues: ArrayBuffer }): void }) => options.success({ randomValues: new Uint8Array(16).fill(4).buffer }),
      getStorageSync: (key: string) => stored.get(key) ?? '', setStorageSync: (key: string, value: string) => stored.set(key, value), removeStorageSync: (key: string) => stored.delete(key),
      request: (options: { url: string; success(value: { statusCode: number; data: unknown }): void }) => {
        requests++;
        const path = new URL(options.url).pathname;
        const result = path === '/api/mini-uat/code' ? { statusCode: 200, data: { code: 'synthetic-vm-code' } }
          : forbidden ? { statusCode: 403, data: { code: 'FORBIDDEN', message: '当前岗位无权操作。', requestId: 'synthetic-vm' } }
          : badResponse ? { statusCode: 201, data: { state: 'UNBOUND' } }
          : path === '/api/mini/auth/login' ? { statusCode: 201, data: { state: 'UNBOUND', token: 'a'.repeat(64), expiresAt: session.expiresAt } }
          : path === '/api/mini/binding' ? { statusCode: 200, data: { bound: true, bindingId: session.bindingId, staff: { id: session.staff.id, name: session.staff.name } } }
          : { statusCode: 200, data: { session } };
        options.success(result); return { abort() {} };
      },
    },
    ...(mode === 'function-stub' ? { Function: function () { return function () {}; } } : {}),
  };
  runInNewContext(code.get(profile)!, scope, { contextCodeGeneration: { strings: false, wasm: false } });
  if (!app) throw new Error('Native App was not registered');
  const auth = app.globalData.services.auth;
  await auth.login(); expect(auth.failure?.code ?? null).toBeNull(); expect(auth.state).toBe('UNBOUND'); expect(nativeLogins).toBe(profile === 'uat' ? 0 : 1);
  const beforeInvalid = requests;
  await auth.bind('invalid'); expect(auth.failure?.code).toBe('VALIDATION_ERROR'); expect(requests).toBe(beforeInvalid);
  await auth.bind('a'.repeat(43)); expect(auth.failure?.code ?? null).toBeNull(); expect(auth.state).toBe('BOUND');
  forbidden = true; await auth.refresh(); expect(auth.failure?.code).toBe('FORBIDDEN'); expect(auth.state).toBe('SIGNED_OUT');
  forbidden = false; badResponse = true; await auth.login(); expect(auth.failure?.code).toBe('RESPONSE_UNRECOGNIZED'); expect(auth.state).toBe('SIGNED_OUT');
  expect(stored.size).toBe(profile === 'uat' ? 1 : 0);
});
}
