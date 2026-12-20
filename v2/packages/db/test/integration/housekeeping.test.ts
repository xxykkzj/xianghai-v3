import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';
const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
async function isolated(body: (c: PoolClient) => Promise<void>) { const c = await handle.pool.connect(); try { await c.query('BEGIN'); await body(c); } finally { await c.query('ROLLBACK'); c.release(); } }
async function validate(c: PoolClient) { await c.query('SET CONSTRAINTS ALL IMMEDIATE'); await c.query('SET CONSTRAINTS ALL DEFERRED'); }
async function room(c: PoolClient) {
  const id = randomUUID(), building = randomUUID(), floor = randomUUID(), type = randomUUID(), bed = randomUUID(), actor = randomUUID();
  await c.query("INSERT INTO staff(id,name) VALUES($1,'合成保洁操作员')", [actor]);
  await c.query("INSERT INTO building(id,name) VALUES($1::uuid,$2)", [building, syntheticLabel(building)]);
  await c.query("INSERT INTO floor(id,building_id,name) VALUES($1::uuid,$2,$3)", [floor, building, syntheticLabel(floor)]);
  await c.query("INSERT INTO room_type(id,name,default_bed_count,gender_policy) VALUES($1::uuid,$2,1,'ANY')", [type, syntheticLabel(type)]);
  await c.query("INSERT INTO room(id,building_id,floor_id,room_type_id,number,kind) VALUES($1::uuid,$2,$3,$4,$5,'GUEST')", [id, building, floor, type, syntheticLabel(id)]);
  await c.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'合成床')", [bed, id]); return { id, bed, actor };
}
async function stay(c: PoolClient, r: Awaited<ReturnType<typeof room>>, actual: string | null = null, ended = false) {
  const id = randomUUID(), reservation = randomUUID();
  await c.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK','ROOM_BLOCK','[2099-01-01,2099-01-05)')", [reservation]);
  await c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key,status,actual_check_in_at,actual_check_out_at) VALUES($1,$2,$3,'[2099-01-01,2099-01-05)',true,'MALE',$4,$5,$6)", [id, reservation, r.id, ended ? 'CHECKED_OUT' : actual ? 'IN_HOUSE' : 'RESERVED', actual, ended ? '2099-01-02T02:00:00Z' : null]);
  if (!ended) await c.query("INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,during,active) VALUES($1,$2,$3,$4,'[2099-01-01,2099-01-05)',true)", [randomUUID(), id, r.id, r.bed]);
  return id;
}
async function source(c: PoolClient, task: string, stayId: string) {
  const event = randomUUID(); await c.query("INSERT INTO stay_event(id,room_stay_id,type) VALUES($1,$2,'CHECKED_OUT')", [event, stayId]);
  await c.query('INSERT INTO task_source(id,task_id,stay_event_id,room_stay_id) VALUES($1,$2,$3,$4)', [randomUUID(), task, event, stayId]); return event;
}
async function maintenance(c: PoolClient, r: Awaited<ReturnType<typeof room>>, range = '[2020-01-01,2020-01-02)', createdAt = '2020-01-01T00:00:00Z') {
  const task = randomUUID(), closure = randomUUID();
  await c.query("INSERT INTO room_closure(id,room_id,during,type,reason) VALUES($1,$2,$3,'MAINTENANCE','合成维修')", [closure, r.id, range]);
  await c.query("INSERT INTO task(id,room_id,type,description,closure_id,created_at) VALUES($1,$2,'MAINTENANCE','合成维修',$3,$4)", [task, r.id, closure, createdAt]); return { task, closure };
}
describe('HK-01 HK-04 HK-05 direct PostgreSQL housekeeping boundaries', () => {
  it('HK-01 HK-03 newly appended departure increments the task version; duplicate source does not', async () => isolated(async c => {
    const r = await room(c), s = await stay(c, r, '2099-01-01T02:00:00Z', true), task = randomUUID();
    await c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [task, r.id]); const event = await source(c, task, s); await validate(c);
    expect((await c.query('SELECT version FROM task WHERE id=$1', [task])).rows[0]).toEqual({ version: 2 });
    await c.query('INSERT INTO task_source(id,task_id,stay_event_id,room_stay_id) VALUES($1,$2,$3,$4) ON CONFLICT(stay_event_id) DO NOTHING', [randomUUID(), task, event, s]); await validate(c);
    expect((await c.query('SELECT version FROM task WHERE id=$1', [task])).rows[0]).toEqual({ version: 2 });
  }));
  it('HK-01 HK-04 a completed task cannot absorb a later departure source', async () => isolated(async c => {
    const r = await room(c), s = await stay(c, r, '2099-01-01T02:00:00Z', true), task = randomUUID();
    await c.query("INSERT INTO task(id,room_id,type,status,completed_by,completed_at) VALUES($1,$2,'CLEANING','DONE',$3,now())", [task, r.id, r.actor]);
    await expect(source(c, task, s)).rejects.toThrow('TASK_SOURCE_CLOSED');
  }));
  it('HK-05 overdue maintenance blocks direct actual arrival while finite future reservation remains legal', async () => isolated(async c => {
    const r = await room(c); await maintenance(c, r); const s = await stay(c, r); await validate(c);
    await c.query("UPDATE room_stay SET status='IN_HOUSE',actual_check_in_at='2099-01-01T02:00:00Z' WHERE id=$1", [s]); await expect(validate(c)).rejects.toThrow('TASK_MAINTENANCE_BLOCKED');
  }));
  it('HK-05 completing a future repair early creates an empty actual blocker and cancels only its closure', async () => isolated(async c => {
    const r = await room(c), m = await maintenance(c, r, '[2099-01-10,2099-01-12)', '2099-01-01T00:00:00Z');
    await c.query("UPDATE task SET status='DONE',completed_by=$2,completed_at='2099-01-02T00:00:00Z',blocking_released_at='2099-01-02T00:00:00Z' WHERE id=$1", [m.task, r.actor]);
    await c.query("UPDATE room_closure SET active=false,cancelled_at=now(),cancelled_by=$2,cancel_reason='合成提前完成' WHERE id=$1", [m.closure, r.actor]);
    await stay(c, r, '2099-01-01T02:00:00Z'); await validate(c);
    expect((await c.query("SELECT blocking_from,blocking_released_at FROM task WHERE id=$1", [m.task])).rows[0]).toEqual({ blocking_from: new Date('2099-01-09T16:00:00Z'), blocking_released_at: new Date('2099-01-02T00:00:00Z') });
  }));
  it('HK-05 future maintenance does not turn today actual-open occupancy into an infinite future conflict', async () => isolated(async c => {
    const r = await room(c); await stay(c, r, '2099-01-01T02:00:00Z'); await maintenance(c, r, '[2099-01-10,2099-01-12)', '2099-01-01T00:00:00Z'); await validate(c);
  }));
  it('HK-05 completed maintenance still rejects backfilled actual admission inside its historical blocker', async () => isolated(async c => {
    const r = await room(c), m = await maintenance(c, r); const s = await stay(c, r);
    await c.query("UPDATE task SET status='DONE',completed_by=$2,completed_at='2099-01-03T00:00:00Z',blocking_released_at='2099-01-03T00:00:00Z' WHERE id=$1", [m.task, r.actor]);
    await c.query("UPDATE room_closure SET active=false,cancelled_at=now(),cancel_reason='合成完成' WHERE id=$1", [m.closure]); await validate(c);
    await c.query("UPDATE room_stay SET status='IN_HOUSE',actual_check_in_at='2099-01-01T02:00:00Z' WHERE id=$1", [s]); await expect(validate(c)).rejects.toThrow('TASK_MAINTENANCE_BLOCKED');
  }));
  it('HK-05 direct cancellation of a linked closure cannot bypass unfinished maintenance', async () => isolated(async c => {
    const r = await room(c), m = await maintenance(c, r); await validate(c);
    await c.query("UPDATE room_closure SET active=false,cancelled_at=now(),cancel_reason='合成旁路' WHERE id=$1", [m.closure]); await expect(validate(c)).rejects.toThrow('TASK_CLOSURE_LINKED');
  }));
  it.each(['MAINTENANCE', 'INSPECTION'])('HK-05 HK-07 nonblocking %s can finish while a guest is in house', async type => isolated(async c => {
    const r = await room(c); await stay(c, r, '2099-01-01T02:00:00Z');
    await c.query("INSERT INTO task(id,room_id,type,status,completed_by,completed_at) VALUES($1,$2,$3,'DONE',$4,now())", [randomUUID(), r.id, type, r.actor]); await validate(c);
  }));
});

describe('HK-01 HK-05 opposite ends and independent connection races', () => {
  it('HK-05 direct PERSON child admission is blocked after its parent and both finite holds are valid', async () => isolated(async c => {
    const r = await room(c); await maintenance(c, r); const reservation = randomUUID(), person = randomUUID(), member = randomUUID(), stayId = randomUUID(), occupant = randomUUID();
    await c.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK','PERSON','[2099-01-01,2099-01-05)')", [reservation]);
    await c.query("INSERT INTO person(id,name,gender) VALUES($1,'合成直库人','MALE')", [person]);
    await c.query("INSERT INTO reservation_member(id,reservation_id,person_id,name_snapshot,gender_snapshot,during) VALUES($1,$2,$3,'合成直库人','MALE','[2099-01-01,2099-01-05)')", [member, reservation, person]);
    await c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key) VALUES($1,$2,$3,'[2099-01-01,2099-01-05)',false,'MALE')", [stayId, reservation, r.id]);
    await c.query("INSERT INTO room_stay_occupant(id,member_id,person_id,reservation_id,room_stay_id,room_id,bed_id,during) VALUES($1,$2,$3,$4,$5,$6,$7,'[2099-01-01,2099-01-05)')", [occupant, member, person, reservation, stayId, r.id, r.bed]);
    await c.query("INSERT INTO person_hold(id,occupant_id,person_id,during,active) VALUES($1,$2,$3,'[2099-01-01,2099-01-05)',true)", [randomUUID(), occupant, person]);
    await c.query("INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,occupant_id,during,active) VALUES($1,$2,$3,$4,$5,'[2099-01-01,2099-01-05)',true)", [randomUUID(), stayId, r.id, r.bed, occupant]); await validate(c);
    await c.query("UPDATE room_stay SET status='IN_HOUSE',actual_check_in_at='2099-01-01T02:00:00Z' WHERE id=$1", [stayId]);
    await c.query("UPDATE room_stay_occupant SET actual_check_in_at='2099-01-01T02:00:00Z' WHERE id=$1", [occupant]); await expect(validate(c)).rejects.toThrow('TASK_MAINTENANCE_BLOCKED');
  }));
  it('HK-05 current blocking maintenance cannot be created underneath an already admitted guest', async () => isolated(async c => {
    const r = await room(c); await stay(c, r, '2026-01-01T02:00:00Z'); await validate(c);
    await expect(maintenance(c, r)).rejects.toThrow('TASK_ROOM_OCCUPIED');
  }));
  it('HK-05 admission at the exact completed blocker release is legal', async () => isolated(async c => {
    const r = await room(c), m = await maintenance(c, r);
    await c.query("UPDATE task SET status='DONE',completed_by=$2,completed_at='2099-01-01T02:00:00Z',blocking_released_at='2099-01-01T02:00:00Z' WHERE id=$1", [m.task, r.actor]);
    await c.query("UPDATE room_closure SET active=false,cancelled_at=now(),cancel_reason='合成完成' WHERE id=$1", [m.closure]); await stay(c, r, '2099-01-01T02:00:00Z'); await validate(c);
  }));
  it.each(['DELETE', 'UPDATE'])('HK-05 linked closure %s cannot erase or move immutable blocker history', async operation => isolated(async c => {
    const r = await room(c), m = await maintenance(c, r); await validate(c);
    await expect(c.query(operation === 'DELETE' ? 'DELETE FROM room_closure WHERE id=$1' : "UPDATE room_closure SET during='[2020-02-01,2020-02-02)' WHERE id=$1", [m.closure])).rejects.toThrow('TASK_CLOSURE_LINKED');
  }));
  it('HK-01 two independent connections append separate departures without lost task versions', async () => {
    const setup = await handle.pool.connect(); let r: Awaited<ReturnType<typeof room>>, first: string, second: string; const task = randomUUID();
    try { await setup.query('BEGIN'); r = await room(setup); first = await stay(setup, r, '2099-01-01T02:00:00Z', true); second = await stay(setup, r, '2099-01-01T02:00:00Z', true); await setup.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [task, r.id]); await setup.query('COMMIT'); } finally { setup.release(); }
    const append = async (stayId: string) => { const c = await handle.pool.connect(); try { await c.query('BEGIN'); await c.query("SET LOCAL lock_timeout='5s'"); await source(c, task, stayId); await c.query('COMMIT'); } catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); } };
    await Promise.all([append(first!), append(second!)]);
    expect((await handle.pool.query('SELECT version FROM task WHERE id=$1', [task])).rows[0]).toEqual({ version: 3 });
    expect((await handle.pool.query('SELECT id FROM task_source WHERE task_id=$1', [task])).rowCount).toBe(2);
  });
});
