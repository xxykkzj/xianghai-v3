import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { NativeAuth } from '../src/core/auth.js';
import type { MiniClient } from '../src/core/runtime.js';
const exec = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url));
let folder = ''; const bundles = new Map<string, string>();
beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'hms-mini-build-test-'));
  const output = path.join(folder, 'production');
  await exec(process.execPath, ['build.mjs', '--test-output', output], { cwd: root, env: { ...process.env, V2_MINI_API_BASE_URL: 'https://synthetic.example.test' } });
  for (const entry of ['app', 'pages/tasks/index', 'pages/task-detail/index']) bundles.set(entry, await readFile(path.join(output, entry + '.js'), 'utf8'));
});
afterAll(async () => { if (folder) await rm(folder, { recursive: true, force: true }); });
type NativeApp = { globalData: { services: { auth: NativeAuth; api: MiniClient } } };
type NativePage = { data: Record<string, unknown>; setData(value: Record<string, unknown>): void; onLoad(options: Record<string, string>): void; onShow(): Promise<void>; onUnload(): void; refresh(): void; complete?(): void };
type Result = { statusCode: number; data: unknown };
const staff = { id: '00000000-0000-4000-8000-000000000003', name: '合成保洁' };
const taskId = '70000000-0000-4000-8000-000000000001';
const session = { scope: 'MINIPROGRAM', staff: { ...staff, status: 'ACTIVE' }, bindingId: '00000000-0000-4000-8000-000000000009', capabilities: ['session.read', 'tasks.read', 'tasks.cleaning.complete'], expiresAt: '2030-01-01T00:00:00Z' };
const task = { id: taskId, version: 1, type: 'CLEANING', status: 'DONE', description: '合成清扫', room: { id: '40000000-0000-4000-8000-000000000001', number: '合成101', buildingId: '10000000-0000-4000-8000-000000000001', buildingName: '合成楼', floorId: '20000000-0000-4000-8000-000000000001', floorName: '合成层' }, assignee: staff, createdAt: '2026-10-01T00:00:00Z', completedAt: '2026-10-01T01:00:00Z', completedBy: staff, allowedActions: [], blockedReasons: [] };
const roomState = { baseState: 'AVAILABLE', needsVerification: false, verificationReasons: [], people: 0, occupiedBeds: 0, heldBeds: 0, unknownReason: null };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
async function environment() {
  let app: NativeApp | undefined; const navigations: string[] = [], stored = new Map<string, string>();
  const control: { status: number; holdList: boolean; releaseList?: () => void; holdComplete: boolean; releaseComplete?: () => void; holdConfirmation: boolean; releaseConfirmation?: () => void; holdRandom: boolean; releaseRandom?: () => void; completions: number } = { status: 200, holdList: false, holdComplete: false, holdConfirmation: false, holdRandom: false, completions: 0 };
  const wx = {
    login: (options: { success(value: { code: string }): void }) => options.success({ code: 'synthetic-page-code' }),
    getRandomValues: (options: { success(value: { randomValues: ArrayBuffer }): void }) => { const deliver=()=>options.success({ randomValues: new Uint8Array(16).fill(4).buffer }); if(control.holdRandom)control.releaseRandom=deliver;else deliver(); },
    getStorageSync: (key: string) => stored.get(key) ?? '', setStorageSync: (key: string, value: string) => stored.set(key, value), removeStorageSync: (key: string) => stored.delete(key),
    reLaunch: (options: { url: string }) => { navigations.push(options.url); },
    showModal: (options: { success(value: { confirm: boolean }): void }) => { if (control.holdConfirmation) control.releaseConfirmation = () => options.success({ confirm: true }); else options.success({ confirm: true }); },
    request: (options: { url: string; success(value: Result): void }) => {
      const endpoint = new URL(options.url).pathname; if (endpoint.endsWith('/complete')) control.completions++;
      const result: Result = endpoint.endsWith('/auth/login') ? { statusCode: 201, data: { state: 'BOUND', token: 'a'.repeat(64), expiresAt: session.expiresAt, session } }
        : endpoint.endsWith('/session') ? { statusCode: 200, data: { session } }
        : control.status !== 200 ? { statusCode: control.status, data: { code: control.status === 401 ? 'SESSION_EXPIRED' : 'FORBIDDEN', message: control.status === 401 ? '登录会话已失效，请重新登录。' : '当前岗位无权操作。', requestId: 'synthetic-page' } }
        : endpoint.endsWith('/options') ? { statusCode: 200, data: { buildings: [{ id: task.room.buildingId, name: task.room.buildingName, floors: [{ id: task.room.floorId, name: task.room.floorName }] }], assignees: [] } }
        : endpoint.endsWith('/tasks') ? { statusCode: 200, data: { tasks: [task], nextCursor: null, generatedAt: task.createdAt } }
        : { statusCode: 200, data: { task: control.holdComplete ? { ...task, status: 'PENDING', completedAt: null, completedBy: null, allowedActions: ['COMPLETE'] } : task, roomState } };
      if (control.holdList && endpoint.endsWith('/tasks')) control.releaseList = () => options.success(result);
      else if (control.holdComplete && endpoint.endsWith('/complete')) control.releaseComplete = () => options.success({ statusCode: 200, data: { task, roomState } });
      else options.success(result);
      return { abort() {} }; // Late delivery is deliberate: cancellation must also have a logical guard.
    },
  };
  const pages: NativePage[] = [];
  const base = { wx, getApp: () => app, getCurrentPages: () => pages };
  runInNewContext(bundles.get('app')!, { ...base, App: (value: NativeApp) => { app = value; } }, { contextCodeGeneration: { strings: false, wasm: false } });
  if (!app) throw new Error('App missing');
  const services = app.globalData.services; await services.auth.login(); expect(services.auth.state).toBe('BOUND');
  async function page(entry: 'pages/tasks/index' | 'pages/task-detail/index') {
    let value: NativePage | undefined;
    // Each real native entry is a separate bundle with its own error constructor.
    runInNewContext(bundles.get(entry)!, { ...base, Page: (input: NativePage) => { value = input; input.setData = data => { Object.assign(input.data, data); }; } }, { contextCodeGeneration: { strings: false, wasm: false } });
    if (!value) throw new Error('Page missing');
    pages.push(value); value.onLoad({ id: taskId }); await value.onShow(); return value;
  }
  return { services, control, navigations, stored, page };
}
it('IAM-03 IAM-04 revoked binding 401 crosses App/page bundles, clears all live caches and rejects late reads', async () => {
  const env = await environment(), list = await env.page('pages/tasks/index'), detail = await env.page('pages/task-detail/index');
  expect(list.data['tasks']).toHaveLength(1); expect(detail.data['task']).toMatchObject({ status: 'DONE' });
  env.control.holdList = true; list.refresh();
  env.control.status = 401; detail.refresh(); await settle();
  expect(env.services.auth.state).toBe('SIGNED_OUT'); expect(env.services.auth.session).toBeNull(); expect(env.services.api.hasToken()).toBe(false);
  expect(env.services.auth.failure?.code).toBe('SESSION_EXPIRED'); expect(env.navigations).toContain('/pages/login/index');
  expect(detail.data['task']).toBeNull(); expect(detail.data['success']).toBe(''); expect(list.data['tasks']).toEqual([]); expect(list.data['name']).toBe('');
  env.control.releaseList?.(); await settle(); expect(list.data['tasks']).toEqual([]); expect(env.services.auth.state).toBe('SIGNED_OUT');
  detail.onUnload(); list.onUnload();
});
it('IAM-04 cross-bundle 403 preserves structured denial and clears task data without logging out', async () => {
  const env = await environment(), detail = await env.page('pages/task-detail/index');
  env.control.status = 403; detail.refresh(); await settle();
  expect(detail.data['error']).toBe('当前岗位无权操作。'); expect(detail.data['task']).toBeNull();
  expect(env.services.auth.state).toBe('BOUND'); expect(env.services.api.hasToken()).toBe(true); expect(env.navigations).toEqual([]);
  detail.onUnload();
});
it('IAM-03 HK-03 session loss preserves the operation UUID but cannot apply a late completion or clear its recovery key', async () => {
  const env = await environment(); env.control.holdComplete = true; const detail = await env.page('pages/task-detail/index');
  detail.complete?.(); await settle(); expect(env.stored.size).toBe(1); const saved = [...env.stored];
  env.control.status = 401; detail.refresh(); await settle(); expect(env.services.auth.state).toBe('SIGNED_OUT');
  env.control.releaseComplete?.(); await settle();
  expect(detail.data['task']).toBeNull(); expect(detail.data['success']).toBe(''); expect([...env.stored]).toEqual(saved); expect(env.services.api.hasToken()).toBe(false);
  detail.onUnload();
});

it('IAM-03 HK-03 confirmation accepted after session revocation cannot create a recovery key or send a write', async () => {
  const env = await environment(); env.control.holdComplete = true; env.control.holdConfirmation = true;
  const detail = await env.page('pages/task-detail/index'); detail.complete?.(); await settle();
  env.control.status = 401; detail.refresh(); await settle();
  env.control.releaseConfirmation?.(); await settle();
  expect(env.services.auth.state).toBe('SIGNED_OUT'); expect(env.stored.size).toBe(0); expect(env.control.completions).toBe(0); detail.onUnload();
});

it('IAM-03 HK-03 randomness delivered after session revocation cannot store or submit a new operation', async () => {
  const env = await environment(); env.control.holdComplete = true;
  const detail = await env.page('pages/task-detail/index'); env.control.holdRandom = true; detail.complete?.(); await settle();
  env.control.status = 401; detail.refresh(); await settle();
  env.control.releaseRandom?.(); await settle();
  expect(env.services.auth.state).toBe('SIGNED_OUT'); expect(env.stored.size).toBe(0); expect(env.control.completions).toBe(0); detail.onUnload();
});
