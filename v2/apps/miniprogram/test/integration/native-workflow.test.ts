import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it, inject } from 'vitest';
import { SessionResponseSchema, WechatInvitationResponseSchema, StayOperationResponseSchema, TaskResponseSchema } from '@hms/contracts';
import { createWechatSimulator } from '../../../../packages/simulators/src/index.js';
import { createDevelopmentApplication } from '../../../api/src/dev-application.js';
import { MiniClient, type NativePlatform } from '../../src/core/runtime.js';
import { NativeAuth } from '../../src/core/auth.js';
import { NativeTasks, NativeTaskDetail, viewTask } from '../../src/core/tasks.js';

const origin = 'http://127.0.0.1:5173';
const provider = createWechatSimulator();
let application: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let address = ''; let cookie = ''; let csrf = '';
beforeAll(async () => {
  application = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-native-client-development-key', outboxQueue: `hms.native.client.${randomUUID()}`,
    wechat: { appId: provider.appId, hmacKey: Buffer.alloc(32, 81), provider } });
  await application.app.listen({ host: '127.0.0.1', port: 0 });
  address = await application.app.getUrl();
  const response = await fetch(address + '/api/dev/login', { method: 'POST', headers: { origin, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify({ staffId: '00000000-0000-4000-8000-000000000001' }) });
  expect(response.status).toBe(201);
  cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  csrf = SessionResponseSchema.parse(await response.json()).csrfToken;
});
afterAll(async () => { await application?.close(); });
async function web(path: string, body: object) {
  const response = await fetch(address + '/api' + path, { method: 'POST', headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const result: unknown = await response.json();
  const code = result && typeof result === 'object' && 'code' in result ? String(result.code) : '';
  expect(response.ok, `${path}: ${response.status} ${code}`).toBe(true); return result;
}
async function native() {
  const staffId = randomUUID();
  await application.runtime.db.transaction().execute(async db => {
    await db.insertInto('staff').values({ id: staffId, name: `合成原生员工${staffId.slice(0, 6)}`, dingtalk_user_id: null }).execute();
    await db.insertInto('staff_role').values({ staff_id: staffId, role: 'HOUSEKEEPING' }).execute();
  });
  const invitation = WechatInvitationResponseSchema.parse(await web('/wechat/invitations', { staffId }));
  const storage = new Map<string, string>(); const paths: string[] = [];
  const behavior: { confirmed: boolean; dropAction: 'claim'|'start'|'complete'|null; confirmations: number } = { confirmed: true, dropAction: null, confirmations: 0 };
  const openid = `synthetic-native-client-${randomUUID()}`;
  const platform: NativePlatform = {
    login: async () => provider.issueCode(openid), randomBytes: async () => randomBytes(16),
    confirm: async () => { behavior.confirmations++; return behavior.confirmed; },
    storage: { get: key => storage.get(key) ?? null, set: (key, value) => { storage.set(key, value); }, remove: key => { storage.delete(key); } },
    http: input => {
      const url = new URL(input.url); paths.push(url.pathname); const controller = new AbortController();
      return { promise: fetch(address + url.pathname + url.search, { method: input.method, headers: input.headers, signal: controller.signal,
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }) }).then(async response => {
        const data: unknown = await response.json();
        if (behavior.dropAction && url.pathname.endsWith('/' + behavior.dropAction)) { behavior.dropAction = null; throw new Error('Synthetic response loss after real commit'); }
        return { statusCode: response.status, data };
      }), cancel: () => controller.abort() };
    },
  };
  const api = new MiniClient(platform, 'https://synthetic.example.test');
  const auth = new NativeAuth(api, () => {});
  await auth.login(); expect(auth.state).toBe('UNBOUND');
  await auth.bind(invitation.code!); expect(auth.failure?.code ?? null).toBeNull(); expect(auth.state).toBe('BOUND'); expect(auth.session?.staff.id).toBe(staffId);
  expect(storage.size).toBe(0);
  return { api, auth, staffId, storage, paths, behavior };
}
async function occupiedRoom() {
  const id = () => randomUUID(); const building = id(), floor = id(), roomType = id(), room = id(), reservation = id(), stay = id(), bed = id();
  const day = (offset: number) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
  const during = `[${day(0)},${day(2)})`;
  await application.runtime.db.transaction().execute(async db => {
    await db.insertInto('building').values({ id: building, name: `合成原生楼${building.slice(0, 6)}`, key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: '合成原生层' }).execute();
    await db.insertInto('room_type').values({ id: roomType, name: `合成原生型${roomType.slice(0, 6)}`, default_bed_count: 1, gender_policy: 'ANY' }).execute();
    await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: roomType, number: '合成原生房', kind: 'GUEST' }).execute();
    await db.insertInto('bed').values({ id: bed, room_id: room, label: '合成原生床' }).execute();
    await db.insertInto('reservation').values({ id: reservation, reference: `合成原生住宿${reservation}`, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during }).execute();
    await db.insertInto('room_stay').values({ id: stay, reservation_id: reservation, room_id: room, during, exclusive: true, gender_key: 'MALE', status: 'IN_HOUSE', actual_check_in_at: new Date(Date.now() - 1000) }).execute();
    await db.insertInto('bed_hold').values({ id: id(), room_stay_id: stay, room_id: room, bed_id: bed, during, active: true }).execute();
  });
  const departed = StayOperationResponseSchema.parse(await web(`/reservations/${reservation}/stays/check-out`, { expectedVersion: 1, selections: [{ scope: 'ROOM', stayId: stay, expectedStayVersion: 1, returnCardIds: [], capacityDisposition: 'RELEASE' }], occurrence: { kind: 'NOW' } }));
  expect(departed.cleaningTasks).toHaveLength(1);
  return { building, floor, room, taskId: departed.cleaningTasks[0]!.id };
}
it('HK-01 HK-02 HK-03 HK-04 IAM-03: native controllers bind, filter, confirm and reconcile actual checkout cleaning through real HTTP/PG', async () => {
  const n = await native(), room = await occupiedRoom();
  const list = new NativeTasks(n.api, () => {}); await list.loadOptions(); expect(list.options.assignees).toEqual([]);
  await list.filterBy(room.building, room.floor); expect(list.tasks.map(task => task.id)).toEqual([room.taskId]);
  for (const forbidden of ['reservationId', 'occupant', 'phone', 'document', 'lockCode']) expect(JSON.stringify(list.tasks)).not.toContain(`"${forbidden}"`);
  const principal = `${n.staffId}:${n.auth.session!.bindingId}`;
  const detail = new NativeTaskDetail(n.api, room.taskId, principal, () => {}); await detail.load(); await detail.act('claim'); await detail.act('start'); expect(detail.value?.task.status).toBe('IN_PROGRESS');
  n.behavior.confirmed = false; const before = n.paths.length; await detail.act('complete'); expect(n.paths).toHaveLength(before); expect(n.storage.size).toBe(0);
  const original = detail.value!.task;
  n.behavior.confirmed = true; n.behavior.dropAction = 'complete'; await detail.act('complete'); expect(detail.operation.failure?.kind).toBe('unknown');
  const key = detail.operation.pending;
  expect(key).toMatch(/^[a-f\d-]{36}$/i);
  expect([...n.storage.values()].map(value => JSON.parse(value) as unknown)).toEqual([{
    key, action: 'complete', roomNumber: original.room.number, buildingName: original.room.buildingName,
    at: expect.any(String), expectedVersion: original.version,
  }]);
  detail.dispose();
  const recovered = new NativeTaskDetail(n.api, room.taskId, principal, () => {});
  expect(recovered.operation.pending).toBe(key);
  await recovered.operation.reconcile();
  expect(recovered.value?.task).toMatchObject({ status: 'DONE', completedBy: { id: n.staffId } }); expect(recovered.value?.roomState.baseState).toBe('AVAILABLE'); expect(n.storage.size).toBe(0);
  expect(await application.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', room.taskId).where('action', '=', 'task.complete').execute()).toHaveLength(1);
  await web(`/wechat/bindings/${n.auth.session!.bindingId}/revoke`, { expectedVersion: 1, confirmed: true });
  await recovered.load(); expect(recovered.failure?.status).toBe(401); expect(recovered.failure?.code).toBe('SESSION_EXPIRED'); expect(recovered.value).toBeNull(); expect(list.tasks).toEqual([]); expect(n.api.hasToken()).toBe(false); expect(n.auth.state).toBe('SIGNED_OUT'); expect(n.auth.session).toBeNull();
  recovered.dispose(); list.dispose();
});
it.each(['claim','start'] as const)('HK-03 INV-G the list rereads after a lost detail-page %s reply and still allows completion', async action => {
  const n = await native(), room = await occupiedRoom();
  const principal = `${n.staffId}:${n.auth.session!.bindingId}`;
  const list = new NativeTasks(n.api, () => {});
  await list.filterBy(room.building, room.floor);
  const before = list.tasks[0]!;
  const detail = new NativeTaskDetail(n.api, room.taskId, principal, () => {});
  await detail.load();
  n.behavior.dropAction = action;
  await detail.act(action);
  expect(detail.operation.failure?.kind).toBe('unknown');
  const key = detail.operation.pending;
  expect(key).not.toBeNull();
  detail.dispose();

  expect(list.restoreCompletions(principal, () => [...n.storage.keys()])).toBe(true);
  expect(list.completionBlocked(room.taskId)).toBe(true);
  await list.complete(room.taskId, principal);
  expect(n.behavior.confirmations).toBe(0);
  const start = n.paths.length;
  await list.reconcile(room.taskId);
  expect(n.paths.slice(start)).toEqual([`/api/mini/tasks/${room.taskId}/operations/${key}`, '/api/mini/tasks']);
  expect(list.tasks).toMatchObject([{ id: room.taskId, version: before.version + 1, status: action === 'claim' ? 'PENDING' : 'IN_PROGRESS' }]);
  expect(list.completionBlocked(room.taskId)).toBe(false);
  expect(list.completionSuccess).toBe('');
  expect(n.storage.size).toBe(0);

  await list.complete(room.taskId, principal);
  expect(n.behavior.confirmations).toBe(1);
  expect(list.tasks).toEqual([]);
  await list.load();
  expect(list.tasks).toEqual([]);
  expect(await application.runtime.db.selectFrom('task').select('status').where('id', '=', room.taskId).executeTakeFirstOrThrow()).toEqual({ status: 'DONE' });
  list.dispose();
});
it('HK-05 HK-06 IAM-04: native repair is read-only and latest role removal blocks the next real request', async () => {
  const n = await native(), room = await occupiedRoom();
  const version = (await application.runtime.db.selectFrom('room').select('version').where('id', '=', room.room).executeTakeFirstOrThrow()).version;
  const repair = TaskResponseSchema.parse(await web('/tasks', { roomId: room.room, expectedRoomVersion: version, type: 'MAINTENANCE', description: '合成原生只读维修', closure: null })).task;
  const detail = new NativeTaskDetail(n.api, repair.id, `${n.staffId}:${n.auth.session!.bindingId}`, () => {}); await detail.load();
  expect(viewTask(detail.value!.task).canComplete).toBe(false); const before = n.paths.length; await detail.act('complete'); expect(n.paths).toHaveLength(before); expect(detail.failure?.code).toBe('FORBIDDEN');
  await application.runtime.db.deleteFrom('staff_role').where('staff_id', '=', n.staffId).execute();
  await detail.load(); expect(detail.failure?.status).toBe(403); expect(detail.value).toBeNull(); expect(n.api.hasToken()).toBe(true);
  await n.auth.refresh(); expect(n.auth.session?.capabilities).toEqual(['session.read']); detail.dispose();
});
