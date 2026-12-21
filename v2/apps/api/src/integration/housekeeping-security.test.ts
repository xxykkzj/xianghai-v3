import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_COOKIE, CSRF_COOKIE } from '../authentication.js';
import { digest } from '../security.js';
import { teamFixture } from './team-test-fixtures.js';
let f: Awaited<ReturnType<typeof teamFixture>>;
type Who = { id: string; cookie: string; csrf: string };
async function login(id: string): Promise<Who> {
  const token = randomBytes(32).toString('hex'), csrf = randomUUID();
  await f.app.runtime.db.insertInto('session').values({ id: randomUUID(), staff_id: id, token_hash: digest(token), csrf_hash: digest(csrf), expires_at: new Date(Date.now() + 3600000) }).execute();
  return { id, csrf, cookie: `${SESSION_COOKIE}=${token}; ${CSRF_COOKIE}=${csrf}` };
}
async function employee(role: 'HOUSEKEEPING' | 'FRONT_DESK' | 'ADMIN' = 'HOUSEKEEPING') {
  const id = randomUUID(); await f.app.runtime.db.insertInto('staff').values({ id, name: `合成任务员工${id.slice(0, 8)}` }).execute();
  await f.app.runtime.db.insertInto('staff_role').values({ staff_id: id, role }).execute(); return login(id);
}
async function mini(who: Who, bindingId?: string) {
  const db = f.app.runtime.db, id = bindingId ?? randomUUID();
  if (!bindingId) await db.insertInto('wechat_binding').values({ id, staff_id: who.id, openid_hmac: digest(`synthetic-openid-${id}`) }).execute();
  const token = randomBytes(32).toString('hex');
  await db.insertInto('mini_session').values({ id: randomUUID(), token_hash: digest(token), code_hmac: digest(randomUUID()), openid_hmac: digest(`synthetic-openid-${id}`), binding_id: id, purpose: 'HOUSEKEEPING', expires_at: new Date(Date.now() + 3600000) }).execute();
  return { token, bindingId: id };
}
function native(token: string, path: string, body?: object, key = randomUUID()) {
  return f.app.app.inject({ method: body ? 'POST' : 'GET', url: `/api/mini${path}`, ...(body ? { payload: body } : {}), headers: { authorization: `Bearer ${token}`, ...(body ? { 'idempotency-key': key } : {}) } });
}
async function fixture(type: 'CLEANING' | 'INSPECTION' | 'MAINTENANCE' = 'CLEANING', sources = 0) {
  return f.app.runtime.db.transaction().execute(async db => {
    const building = randomUUID(), floor = randomUUID(), roomType = randomUUID(), room = randomUUID(), task = randomUUID();
    await db.insertInto('building').values({ id: building, name: syntheticLabel(building), key_mode: 'NONE' }).execute();
    await db.insertInto('floor').values({ id: floor, building_id: building, name: syntheticLabel(floor) }).execute();
    await db.insertInto('room_type').values({ id: roomType, name: syntheticLabel(roomType), default_bed_count: 1, gender_policy: 'ANY' }).execute();
    await db.insertInto('room').values({ id: room, building_id: building, floor_id: floor, room_type_id: roomType, number: '合成回执房', kind: 'GUEST' }).execute();
    await db.insertInto('bed').values({ id: randomUUID(), room_id: room, label: '合成床' }).execute();
    await db.insertInto('task').values({ id: task, room_id: room, type }).execute();
    for (let i = 0; i < sources; i++) {
      const reservation = randomUUID(), stay = randomUUID(), event = randomUUID();
      await db.insertInto('reservation').values({ id: reservation, reference: `合成清扫历史${reservation}`, source: 'FRONT_DESK', mode: 'ROOM_BLOCK', during: '[2026-01-01,2026-01-03)' }).execute();
      await db.insertInto('room_stay').values({ id: stay, reservation_id: reservation, room_id: room, during: '[2026-01-01,2026-01-03)', exclusive: true, gender_key: 'MALE', status: 'CHECKED_OUT', actual_check_in_at: new Date('2026-01-01T00:00:00Z'), actual_check_out_at: new Date('2026-01-02T00:00:00Z') }).execute();
      await db.insertInto('stay_event').values({ id: event, room_stay_id: stay, type: 'CHECKED_OUT', occurred_at: new Date('2026-01-02T00:00:00Z') }).execute();
      await db.insertInto('task_source').values({ id: randomUUID(), task_id: task, room_stay_id: stay, stay_event_id: event, occurred_at: new Date('2026-01-02T00:00:00Z') }).execute();
    }
    return { task, room, version: 1 + sources };
  });
}
beforeAll(async () => { f = await teamFixture(); });
afterAll(async () => { await f?.app.close(); });
describe('HK-03 HK-06 IAM-03 task receipt stable identity and current authority', () => {
  it.each(['seal-first', 'write-first', 'concurrent'] as const)('INV-G HK-03 serializes mini completion and sealing within the same binding (%s)', async order => {
    const who = await employee(), bound = await mini(who), x = await fixture(), key = randomUUID();
    const taskPath = `/tasks/${x.task}`, receiptPath = taskPath + '/operations/' + key;
    const seal = () => native(bound.token, receiptPath + '/abandon', {}, key);
    const submit = () => native(bound.token, taskPath + '/complete', { expectedVersion: x.version, confirmed: true }, key);
    expect((await native(bound.token, receiptPath)).json()).toEqual({ state: 'NOT_FOUND' });
    const [closed, sent] = order === 'seal-first' ? [await seal(), await submit()] : order === 'write-first'
      ? await submit().then(async response => [await seal(), response] as const) : await Promise.all([seal(), submit()]);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json()).toEqual({ state: 'COMPLETED', status: sent.statusCode, body: sent.json() });
    const next = await mini(who, bound.bindingId);
    expect((await native(next.token, receiptPath)).json()).toEqual(closed.json());
    expect((await f.read(receiptPath, who)).json()).toEqual({ state: 'NOT_FOUND' });
    expect((await seal()).json()).toEqual(closed.json());
    expect((await submit()).json()).toEqual(sent.json());
    const succeeded = sent.statusCode === 200;
    if (order !== 'concurrent') expect(succeeded).toBe(order === 'write-first');
    if (!succeeded) expect(sent.json()).toMatchObject({ code: 'OPERATION_ABANDONED' });
    const row = await f.app.runtime.db.selectFrom('task').select(['status', 'version']).where('id', '=', x.task).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: succeeded ? 'DONE' : 'PENDING', version: x.version + (succeeded ? 1 : 0) });
  });
  it('HK-03 same employee Web re-login recovers a create receipt without creating another task', async () => {
    const who = await employee('FRONT_DESK'), x = await fixture('INSPECTION'), key = randomUUID();
    const input = { roomId: x.room, expectedRoomVersion: 1, type: 'INSPECTION', description: '合成重登后核对', closure: null };
    const created = await f.write('/tasks', input, who, 'POST', key); expect(created.statusCode, created.body).toBe(201);
    const next = await login(who.id); const receipt = await f.read(`/tasks/operations/${key}`, next); expect(receipt.json()).toMatchObject({ state: 'COMPLETED', body: created.json() });
    const replay = await f.write('/tasks', input, next, 'POST', key); expect(replay.statusCode, replay.body).toBe(201); expect(replay.json()).toEqual(created.json());
    expect(await f.app.runtime.db.selectFrom('task').select('id').where('room_id', '=', x.room).execute()).toHaveLength(2);
  });
  it('HK-03 HK-06 renewed mini bearer for the same binding recovers the original task receipt', async () => {
    const who = await employee(), first = await mini(who), x = await fixture(), key = randomUUID(), input = { expectedVersion: x.version };
    const claimed = await native(first.token, `/tasks/${x.task}/claim`, input, key); expect(claimed.statusCode, claimed.body).toBe(200);
    const next = await mini(who, first.bindingId), receipt = await native(next.token, `/tasks/${x.task}/operations/${key}`);
    expect(receipt.json()).toMatchObject({ state: 'COMPLETED', body: claimed.json() });
    expect((await native(next.token, `/tasks/${x.task}/claim`, input, key)).json()).toEqual(claimed.json());
  });
  it('HK-06 Web and Mini receipts never cross audiences and an unlinked old bearer cannot read or replay', async () => {
    const who = await employee('ADMIN'), bound = await mini(who), x = await fixture(), key = randomUUID();
    const claimed = await native(bound.token, `/tasks/${x.task}/claim`, { expectedVersion: 1 }, key); expect(claimed.statusCode, claimed.body).toBe(200);
    expect((await f.read(`/tasks/${x.task}/operations/${key}`, who)).json()).toEqual({ state: 'NOT_FOUND' });
    const webKey = randomUUID(), started = await f.write(`/tasks/${x.task}/start`, { expectedVersion: 2 }, who, 'POST', webKey); expect(started.statusCode, started.body).toBe(200);
    expect((await native(bound.token, `/tasks/${x.task}/operations/${webKey}`)).json()).toEqual({ state: 'NOT_FOUND' });
    const revoked = await f.write(`/wechat/bindings/${bound.bindingId}/revoke`, { expectedVersion: 1, confirmed: true }, who); expect(revoked.statusCode, revoked.body).toBe(200);
    expect((await native(bound.token, `/tasks/${x.task}/operations/${key}`)).statusCode).toBe(401);
    expect((await native(bound.token, `/tasks/${x.task}/claim`, { expectedVersion: 1 }, key)).statusCode).toBe(401);
    const rebound = await mini(who); expect((await native(rebound.token, `/tasks/${x.task}/operations/${key}`)).json()).toEqual({ state: 'NOT_FOUND' });
  });
  it('HK-06 current role withdrawal and disabled staff deny cached mutation replay and receipt reads', async () => {
    const who = await employee(), bound = await mini(who), x = await fixture(), key = randomUUID(), input = { expectedVersion: 1 };
    const claimed = await native(bound.token, `/tasks/${x.task}/claim`, input, key); expect(claimed.statusCode, claimed.body).toBe(200);
    await f.app.runtime.db.deleteFrom('staff_role').where('staff_id', '=', who.id).execute();
    expect((await native(bound.token, `/tasks/${x.task}/operations/${key}`)).statusCode).toBe(403); expect((await native(bound.token, `/tasks/${x.task}/claim`, input, key)).statusCode).toBe(403);
    await f.app.runtime.db.insertInto('staff_role').values({ staff_id: who.id, role: 'HOUSEKEEPING' }).execute();
    expect((await native(bound.token, `/tasks/${x.task}/operations/${key}`)).json()).toMatchObject({ state: 'COMPLETED' });
    await f.app.runtime.db.updateTable('staff').set({ status: 'DISABLED' }).where('id', '=', who.id).execute();
    expect((await native(bound.token, `/tasks/${x.task}/operations/${key}`)).json()).toMatchObject({ code: 'STAFF_DISABLED' });
  });
  it('HK-06 Mini administrator cannot claim, start or complete maintenance or see an actionable control', async () => {
    const who = await employee('ADMIN'), bound = await mini(who), x = await fixture('MAINTENANCE');
    const detail = await native(bound.token, `/tasks/${x.task}`); expect(detail.statusCode, detail.body).toBe(200); expect(detail.json()).toMatchObject({ task: { allowedActions: [] } });
    for (const operation of ['claim', 'start', 'complete']) {
      const denied = await native(bound.token, `/tasks/${x.task}/${operation}`, { expectedVersion: 1, ...(operation === 'complete' ? { confirmed: true } : {}) }); expect(denied.statusCode, denied.body).toBe(403);
    }
  });
  it('HK-01 HK-04 independent employees completing together commit one completion and retain every departure source', async () => {
    const x = await fixture('CLEANING', 2), actors = await Promise.all([employee(), employee()]);
    const before = await f.app.runtime.db.selectFrom('task_source').selectAll().where('task_id', '=', x.task).orderBy('id').execute();
    const results = await Promise.all(actors.map(who => f.write(`/tasks/${x.task}/complete`, { expectedVersion: x.version, confirmed: true }, who)));
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]); expect(results.find(r => r.statusCode === 409)!.json()).toMatchObject({ code: 'STALE_VERSION' });
    expect(await f.app.runtime.db.selectFrom('task_source').selectAll().where('task_id', '=', x.task).orderBy('id').execute()).toEqual(before);
    expect(await f.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', x.task).where('action', '=', 'task.complete').execute()).toHaveLength(1);
    expect(await f.app.runtime.db.selectFrom('outbox').select('id').where('topic', '=', 'task.complete').where('payload', '@>', JSON.stringify({ taskId: x.task })).execute()).toHaveLength(1);
  });
});

describe('HK-06 IAM-04 authority is rechecked inside the write lock and for the original receipt operation', () => {
  it.each([false, true])('HK-06 pending mini write cached=%s loses authority while waiting for staff lock', async cached => {
    const who = await employee(), bound = await mini(who), x = await fixture(), key = randomUUID(), input = { expectedVersion: 1, confirmed: true };
    if (cached) { const done = await native(bound.token, `/tasks/${x.task}/complete`, input, key); expect(done.statusCode, done.body).toBe(200); }
    const blocker = await f.app.runtime.pool.connect(); let pending: ReturnType<typeof native> | undefined;
    try {
      await blocker.query('BEGIN'); const pid = (await blocker.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
      await blocker.query('select id from staff where id=$1 for update', [who.id]);
      pending = native(bound.token, `/tasks/${x.task}/complete`, input, key); const dispatched = pending.then(value => value);
      let waiting = false; const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const observed = await f.app.runtime.pool.query<{ n: number }>('select count(*)::int as n from pg_stat_activity where $1::int=any(pg_blocking_pids(pid))', [pid]);
        if (observed.rows[0]!.n > 0) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting, 'The task request must reach its in-transaction staff lock before revocation').toBe(true);
      await blocker.query('delete from staff_role where staff_id=$1', [who.id]); await blocker.query('COMMIT');
      const result = await dispatched; expect(result.statusCode, result.body).toBe(403); expect(result.json()).toMatchObject({ code: 'FORBIDDEN' });
      const task = await f.app.runtime.db.selectFrom('task').select('status').where('id', '=', x.task).executeTakeFirstOrThrow(); expect(task.status).toBe(cached ? 'DONE' : 'PENDING');
      expect(await f.app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', x.task).where('action', '=', 'task.complete').execute()).toHaveLength(cached ? 1 : 0);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; }
  });
  it('HK-06 an employee retaining task read but losing maintenance completion cannot read or replay the old completion receipt', async () => {
    const who = await employee('FRONT_DESK'), x = await fixture('MAINTENANCE'), key = randomUUID(), input = { expectedVersion: 1, confirmed: true };
    const done = await f.write(`/tasks/${x.task}/complete`, input, who, 'POST', key); expect(done.statusCode, done.body).toBe(200);
    await f.app.runtime.db.transaction().execute(async db => { await db.deleteFrom('staff_role').where('staff_id', '=', who.id).execute(); await db.insertInto('staff_role').values({ staff_id: who.id, role: 'HOUSEKEEPING' }).execute(); });
    expect((await f.read(`/tasks/${x.task}`, who)).statusCode).toBe(200);
    expect((await f.read(`/tasks/${x.task}/operations/${key}`, who)).statusCode).toBe(403);
    expect((await f.write(`/tasks/${x.task}/complete`, input, who, 'POST', key)).statusCode).toBe(403);
  });
});
