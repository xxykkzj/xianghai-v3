import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TaskSummary } from '@hms/contracts/housekeeping';
import type { NativeAuth } from '../src/core/auth.js';
import type { MiniClient } from '../src/core/runtime.js';
const exec = promisify(execFile), root = fileURLToPath(new URL('../', import.meta.url));
let folder = ''; const bundles = new Map<string, string>();
beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'hms-mini-build-test-'));
  const output = path.join(folder, 'production');
  await exec(process.execPath, ['build.mjs', '--test-output', output], { cwd: root, env: { ...process.env, V2_MINI_API_BASE_URL: 'https://synthetic.example.test' } });
  for (const entry of ['app', 'pages/tasks/index', 'pages/task-detail/index']) bundles.set(entry, await readFile(path.join(output, entry + '.js'), 'utf8'));
}, 30000);
afterAll(async () => { if (folder) await rm(folder, { recursive: true, force: true }); });
type NativeApp = { globalData: { services: { auth: NativeAuth; api: MiniClient } } };
type PickerEvent = { detail: { value: number } };
type TaskEvent = { currentTarget: { dataset: { id: string } } };
type NativePage = { data: Record<string, unknown>; setData(value: Record<string, unknown>): void; onLoad(options: Record<string, string>): void; onShow(): Promise<void>; onUnload(): void; refresh(): void; complete?(event?: TaskEvent): void; building?(event: PickerEvent): void; floor?(event: PickerEvent): void; more?(): void; reconcile?(event: TaskEvent): void };
type Result = { statusCode: number; data: unknown };
const staff = { id: '00000000-0000-4000-8000-000000000003', name: '合成保洁' };
const taskId = '70000000-0000-4000-8000-000000000001';
const session = { scope: 'MINIPROGRAM', staff: { ...staff, status: 'ACTIVE' }, bindingId: '00000000-0000-4000-8000-000000000009', capabilities: ['session.read', 'tasks.read', 'tasks.cleaning.complete'], expiresAt: '2030-01-01T00:00:00Z' };
const task: TaskSummary = { id: taskId, version: 1, type: 'CLEANING', status: 'DONE', description: '合成清扫', room: { id: '40000000-0000-4000-8000-000000000001', number: '合成101', buildingId: '10000000-0000-4000-8000-000000000001', buildingName: '合成楼', floorId: '20000000-0000-4000-8000-000000000001', floorName: '合成层' }, assignee: staff, createdAt: '2026-10-01T00:00:00Z', completedAt: '2026-10-01T01:00:00Z', completedBy: staff, allowedActions: [], blockedReasons: [] };
const pendingTask: TaskSummary = { ...task, status: 'PENDING', completedAt: null, completedBy: null, allowedActions: ['COMPLETE'] };
const nextTaskId = '70000000-0000-4000-8000-000000000002';
const taskPage = (tasks: TaskSummary[], nextCursor: string|null = null) => ({ statusCode: 200, data: { tasks, nextCursor, generatedAt: task.createdAt } });
const pick = (value: number) => ({ detail: { value } });
const tap = (id: string) => ({ currentTarget: { dataset: { id } } });
const roomState = { baseState: 'AVAILABLE', needsVerification: false, verificationReasons: [], people: 0, occupiedBeds: 0, heldBeds: 0, unknownReason: null };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
async function environment() {
  let app: NativeApp | undefined; const navigations: string[] = [], stored = new Map<string, string>();
  const control: { status: number; holdList: boolean; releaseList?: () => void; listResult: Result; holdComplete: boolean; releaseComplete?: (result?: Result) => void; holdConfirmation: boolean; releaseConfirmation?: (confirm?: boolean) => void; holdRandom: boolean; releaseRandom?: () => void; completions: number; receipt: Result } = { status: 200, holdList: false, listResult: taskPage([task]), holdComplete: false, holdConfirmation: false, holdRandom: false, completions: 0, receipt: { statusCode: 200, data: { state: 'NOT_FOUND' } } };
  const requests: { url: string; method: string; data: unknown; header: Record<string, string>|undefined }[] = [];
  const confirmations: { title: string; content: string }[] = [];
  const wx = {
    login: (options: { success(value: { code: string }): void }) => options.success({ code: 'synthetic-page-code' }),
    getRandomValues: (options: { success(value: { randomValues: ArrayBuffer }): void }) => { const deliver=()=>options.success({ randomValues: new Uint8Array(16).fill(4).buffer }); if(control.holdRandom)control.releaseRandom=deliver;else deliver(); },
    getStorageSync: (key: string) => stored.get(key) ?? '', setStorageSync: (key: string, value: string) => stored.set(key, value), removeStorageSync: (key: string) => stored.delete(key),
    getStorageInfoSync: () => ({ keys: [...stored.keys()] }),
    reLaunch: (options: { url: string }) => { navigations.push(options.url); },
    showModal: (options: { title: string; content: string; success(value: { confirm: boolean }): void }) => {
      confirmations.push({ title: options.title, content: options.content });
      if (control.holdConfirmation) control.releaseConfirmation = (confirm = true) => options.success({ confirm }); else options.success({ confirm: true });
    },
    request: (options: { url: string; method: string; data?: unknown; header?: Record<string, string>; success(value: Result): void }) => {
      const { url, method, data, header } = options;
      requests.push({ url, method, data, header });
      const endpoint = new URL(options.url).pathname; if (endpoint.endsWith('/complete')) control.completions++;
      const result: Result = endpoint.endsWith('/auth/login') ? { statusCode: 201, data: { state: 'BOUND', token: 'a'.repeat(64), expiresAt: session.expiresAt, session } }
        : endpoint.endsWith('/session') ? { statusCode: 200, data: { session } }
        : control.status !== 200 ? { statusCode: control.status, data: { code: control.status === 401 ? 'SESSION_EXPIRED' : 'FORBIDDEN', message: control.status === 401 ? '登录会话已失效，请重新登录。' : '当前岗位无权操作。', requestId: 'synthetic-page' } }
        : endpoint.endsWith('/options') ? { statusCode: 200, data: { buildings: [{ id: task.room.buildingId, name: task.room.buildingName, floors: [{ id: task.room.floorId, name: task.room.floorName }] }], assignees: [] } }
        : endpoint.endsWith('/tasks') ? control.listResult
        : endpoint.endsWith('/abandon') ? { statusCode: 200, data: { state: 'COMPLETED', status: 409, body: { code: 'OPERATION_ABANDONED', message: '已放弃', requestId: 'synthetic-page' } } }
        : endpoint.includes('/operations/') ? control.receipt
        : { statusCode: 200, data: { task: control.holdComplete ? pendingTask : task, roomState } };
      if (control.holdList && endpoint.endsWith('/tasks')) control.releaseList = () => options.success(result);
      else if (control.holdComplete && endpoint.endsWith('/complete')) control.releaseComplete = (response = { statusCode: 200, data: { task, roomState } }) => options.success(response);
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
  return { services, control, navigations, stored, page, requests, confirmations };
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

it('HK-03 changing building or floor clears tasks and the cursor before accepting the latest selection', async () => {
  const env = await environment();
  env.control.listResult = taskPage([pendingTask], taskId);
  const list = await env.page('pages/tasks/index');
  expect(list.data).toMatchObject({ tasks: [expect.objectContaining({ id: taskId })], more: true });

  env.control.holdList = true;
  list.more?.();
  const oldPage = env.control.releaseList;
  list.building?.(pick(1));
  const oldBuilding = env.control.releaseList;
  expect(list.data).toMatchObject({ tasks: [], more: false, loading: true, buildingIndex: 1, floorIndex: 0 });
  expect(new URL(env.requests.at(-1)!.url).search).toBe(`?buildingId=${task.room.buildingId}`);

  env.control.holdList = false;
  env.control.listResult = taskPage([{ ...pendingTask, id: nextTaskId }]);
  list.floor?.(pick(1));
  expect(list.data).toMatchObject({ tasks: [], more: false, loading: true, floorIndex: 1 });
  expect(new URL(env.requests.at(-1)!.url).search).toBe(`?buildingId=${task.room.buildingId}&floorId=${task.room.floorId}`);
  await settle();

  oldPage?.();
  oldBuilding?.();
  await settle();
  expect(list.data).toMatchObject({ tasks: [expect.objectContaining({ id: nextTaskId })], more: false, loading: false });
  list.onUnload();
});

it('HK-03 a failed next page keeps its rows and retry cursor while refresh failure clears them', async () => {
  const env = await environment();
  env.control.listResult = taskPage([pendingTask], taskId);
  const list = await env.page('pages/tasks/index');
  env.control.listResult = { statusCode: 500, data: { code: 'CONNECTION_INTERRUPTED', message: '合成读取失败', requestId: 'synthetic-page' } };

  list.more?.();
  expect(new URL(env.requests.at(-1)!.url).search).toBe(`?after=${taskId}`);
  await settle();
  expect(list.data).toMatchObject({ tasks: [expect.objectContaining({ id: taskId })], more: true, error: '合成读取失败' });

  env.control.listResult = taskPage([{ ...pendingTask, id: nextTaskId }], nextTaskId);
  list.more?.();
  expect(new URL(env.requests.at(-1)!.url).search).toBe(`?after=${taskId}`);
  await settle();
  expect(list.data['tasks']).toHaveLength(2);

  env.control.listResult = { statusCode: 500, data: { code: 'CONNECTION_INTERRUPTED', message: '合成读取失败', requestId: 'synthetic-page' } };
  list.refresh();
  expect(new URL(env.requests.at(-1)!.url).search).toBe('');
  await settle();
  expect(list.data).toMatchObject({ tasks: [], more: false, error: '合成读取失败' });
  list.onUnload();
});

it('HK-03 HK-05 list completion confirms the room and sends the displayed version once for an eligible cleaning task', async () => {
  const env = await environment();
  const maintenance = { ...pendingTask, id: nextTaskId, type: 'MAINTENANCE' as const };
  const other = { ...pendingTask, id: '70000000-0000-4000-8000-000000000003', assignee: { ...staff, id: session.bindingId }, allowedActions: [] };
  env.control.listResult = taskPage([{ ...pendingTask, version: 4 }, maintenance, other]);
  env.control.holdConfirmation = true;
  env.control.holdComplete = true;
  const list = await env.page('pages/tasks/index');
  expect(list.data['tasks']).toMatchObject([
    { id: taskId, canComplete: true },
    { id: maintenance.id, canComplete: false },
    { id: other.id, canComplete: false },
  ]);
  list.complete?.(tap(maintenance.id));
  list.complete?.(tap(other.id));
  expect(env.confirmations).toHaveLength(0);

  list.complete?.(tap(taskId));
  list.complete?.(tap(taskId));
  expect(env.confirmations).toEqual([{ title: '确认完成任务', content: expect.stringContaining('合成楼 合成层 合成101') }]);
  expect(env.control.completions).toBe(0);
  env.control.releaseConfirmation?.();
  await settle();
  list.complete?.(tap(taskId));
  expect(env.control.completions).toBe(1);
  expect(env.requests.at(-1)).toMatchObject({
    url: expect.stringContaining(`/tasks/${taskId}/complete`),
    data: JSON.stringify({ expectedVersion: 4, confirmed: true }),
    header: { 'idempotency-key': expect.stringMatching(/^[\da-f-]{36}$/) },
  });

  env.control.holdList = true;
  list.refresh();
  env.control.releaseComplete?.();
  await settle();
  env.control.releaseList?.();
  await settle();
  list.complete?.(tap(taskId));
  expect(env.control.completions).toBe(1);
  expect(list.data['tasks']).toMatchObject([{ id: maintenance.id }, { id: other.id }]);
  expect(list.data['completionSuccess']).toContain('任务已更新');
  expect(env.stored.size).toBe(0);
  list.onUnload();
});

it('HK-03 cancelling list completion leaves the row actionable and sends no request', async () => {
  const env = await environment();
  env.control.listResult = taskPage([pendingTask]);
  env.control.holdConfirmation = true;
  const list = await env.page('pages/tasks/index');

  list.complete?.(tap(taskId));
  env.control.releaseConfirmation?.(false);
  await settle();
  expect(list.data).toMatchObject({ tasks: [expect.objectContaining({ id: taskId, canComplete: true, completionBlocked: false })] });
  expect(env.control.completions).toBe(0);
  expect(env.stored.size).toBe(0);
  list.onUnload();
});

it('HK-03 an unknown completion locks only its row and reconciliation reuses its original key', async () => {
  const env = await environment();
  const otherRoom = { ...pendingTask.room, number: '合成102' };
  env.control.listResult = taskPage([pendingTask, { ...pendingTask, id: nextTaskId, room: otherRoom }]);
  env.control.holdComplete = true;
  const list = await env.page('pages/tasks/index');
  list.complete?.(tap(taskId));
  await settle();
  const firstWrite = env.requests.at(-1);
  env.control.releaseComplete?.({ statusCode: 503, data: { code: 'CONNECTION_INTERRUPTED', message: '合成写入结果未知', requestId: 'synthetic-page' } });
  await settle();
  expect(list.data).toMatchObject({
    tasks: [{ id: taskId, completionBlocked: true }, { id: nextTaskId, completionBlocked: false }],
    recoveries: [{ id: taskId, room: '合成楼 合成101', pending: true, busy: false }],
  });
  list.complete?.(tap(taskId));
  expect(env.control.completions).toBe(1);

  list.complete?.(tap(nextTaskId));
  await settle();
  expect(env.confirmations).toHaveLength(2);
  expect(env.confirmations[1]?.content).toContain('合成102');
  expect(env.requests.at(-1)).toMatchObject({ method: 'POST', url: expect.stringContaining(`/tasks/${nextTaskId}/complete`) });
  expect(env.control.completions).toBe(2);
  env.control.releaseComplete?.({ statusCode: 200, data: { task: { ...task, id: nextTaskId, room: otherRoom }, roomState } });
  await settle();
  expect(list.data).toMatchObject({ tasks: [{ id: taskId, completionBlocked: true }], recoveries: [{ id: taskId, pending: true }] });
  expect(env.stored.size).toBe(1);

  list.reconcile?.(tap(taskId));
  await settle();
  expect(env.requests.at(-2)).toMatchObject({ method: 'GET', url: `https://synthetic.example.test/api/mini/tasks/${taskId}/operations/${firstWrite?.header?.['idempotency-key']}` });
  expect(env.requests.at(-1)).toEqual(firstWrite);
  env.control.releaseComplete?.();
  await settle();
  expect(list.data).toMatchObject({ tasks: [], recoveries: [] });
  expect(env.stored.size).toBe(0);
  list.onUnload();
});

it('HK-03 a DONE receipt for another task rereads the list without removing either row', async () => {
  const env = await environment();
  const other = { ...pendingTask, id: nextTaskId };
  env.control.listResult = taskPage([pendingTask, other]);
  env.control.holdComplete = true;
  const list = await env.page('pages/tasks/index');
  list.complete?.(tap(taskId));
  await settle();
  env.control.releaseComplete?.({ statusCode: 503, data: { code: 'CONNECTION_INTERRUPTED', message: '合成写入结果未知', requestId: 'synthetic-page' } });
  await settle();

  env.control.receipt = { statusCode: 200, data: { state: 'COMPLETED', status: 200, body: { task: { ...task, id: nextTaskId }, roomState } } };
  env.control.listResult = taskPage([{ ...pendingTask, version: 2 }, other]);
  list.reconcile?.(tap(taskId));
  await settle();
  expect(env.requests.at(-1)).toMatchObject({ method: 'GET', url: 'https://synthetic.example.test/api/mini/tasks' });
  expect(list.data).toMatchObject({ tasks: [{ id: taskId, version: 2, completionBlocked: true }, { id: nextTaskId, completionBlocked: false }], recoveries: [{ id: taskId, pending: true }], completionSuccess: '' });
  expect(env.stored.size).toBe(1);
  list.onUnload();
});

it('HK-03 completing the first 100 of 101 tasks loads the last row automatically', async () => {
  const env = await environment();
  const tasks = Array.from({ length: 101 }, (_, index) => ({
    ...pendingTask,
    id: `70000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    room: { ...pendingTask.room, number: `合成${index + 101}` },
  }));
  const cursor = tasks[99]!.id;
  env.control.listResult = taskPage(tasks.slice(0, 100), cursor);
  env.control.holdComplete = true;
  const list = await env.page('pages/tasks/index');
  expect(list.data['tasks']).toHaveLength(100);

  env.control.listResult = taskPage(tasks.slice(100));
  env.control.holdList = true;
  for (const row of tasks.slice(0, 100)) {
    list.complete?.(tap(row.id));
    await settle();
    env.control.releaseComplete?.({ statusCode: 200, data: { task: { ...task, id: row.id, room: row.room }, roomState } });
    await settle();
  }
  expect(env.control.completions).toBe(100);
  expect(list.data).toMatchObject({ tasks: [], more: true, loading: true });
  expect(new URL(env.requests.at(-1)!.url).search).toBe(`?after=${cursor}`);
  env.control.releaseList?.();
  await settle();
  expect(list.data).toMatchObject({ tasks: [{ id: tasks[100]!.id }], more: false, loading: false });
  list.onUnload();
});

it('HK-03 reopening the list retains both unresolved keys and labels even without visible rows', async () => {
  const env = await environment();
  const prefix = `hms:mini:task:${staff.id}:${session.bindingId}:`;
  env.stored.set(prefix + taskId, taskId);
  env.stored.set(prefix + nextTaskId, JSON.stringify({ key: nextTaskId, buildingName: '合成乙楼', roomNumber: '102' }));
  env.control.listResult = taskPage([]);
  env.control.receipt = { statusCode: 503, data: { code: 'CONNECTION_INTERRUPTED', message: '合成核对失败', requestId: 'synthetic-page' } };
  const list = await env.page('pages/tasks/index');
  expect(list.data).toMatchObject({ tasks: [], recoveries: [
    { id: taskId, room: '合成楼 合成101', pending: true },
    { id: nextTaskId, room: '合成乙楼 102', pending: true },
  ] });
  expect(env.requests.filter(request => request.url.includes('/operations/')).map(request => new URL(request.url).pathname)).toEqual([
    `/api/mini/tasks/${taskId}/operations/${taskId}`, `/api/mini/tasks/${nextTaskId}/operations/${nextTaskId}`,
  ]);
  expect(env.stored.size).toBe(2);
  list.onUnload();
});

it.each(['receipt','replay','seal'] as const)('HK-03 INV-G reopening the task list recovers an absent row through %s', async route => {
  const env = await environment();
  const key = '00000000-0000-4000-8000-000000000001';
  const storedKey = `hms:mini:task:${staff.id}:${session.bindingId}:${taskId}`;
  const otherBinding = `hms:mini:task:${staff.id}:${nextTaskId}:${taskId}`;
  env.stored.set(otherBinding, key);
  env.stored.set(storedKey, route === 'seal' ? key : JSON.stringify({key,action:'complete',roomNumber:task.room.number,at:task.createdAt,expectedVersion:4}));
  env.control.listResult = taskPage([]);
  if (route === 'receipt') env.control.receipt = { statusCode: 200, data: { state: 'COMPLETED', status: 200, body: { task, roomState } } };

  const list = await env.page('pages/tasks/index');
  const taskUrl = `https://synthetic.example.test/api/mini/tasks/${taskId}`;
  const receiptUrl = taskUrl + '/operations/' + key;
  const operations = env.requests.filter(request => request.url.startsWith(taskUrl+'/'));
  expect(operations[0]).toMatchObject({ method: 'GET', url: receiptUrl });
  if (route === 'replay') {
    expect(operations[1]).toMatchObject({ method: 'POST', url: taskUrl+'/complete', header: { 'idempotency-key': key } });
    expect(JSON.parse(String(operations[1]?.data))).toEqual({ expectedVersion: 4, confirmed: true });
  } else if (route === 'seal') {
    expect(operations[1]).toMatchObject({ method: 'POST', url: receiptUrl+'/abandon', header: { 'idempotency-key': key } });
    expect(list.data['completionError']).toBe('上次操作没有送达，请重新办理');
  } else expect(operations).toHaveLength(1);
  expect(list.data).toMatchObject({ tasks: [], recoveries: [] });
  expect([...env.stored]).toEqual([[otherBinding,key]]);
  expect(env.confirmations).toHaveLength(0);
  list.onUnload();
});
