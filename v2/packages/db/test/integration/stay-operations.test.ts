import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createDatabase } from '../../src/index.js';
const handle = createDatabase(inject('databaseUrl'));
afterAll(() => handle.destroy());
const during = '[2099-01-01,2099-01-05)';
async function isolated(body: (c: PoolClient) => Promise<void>) {
  const c = await handle.pool.connect();
  try { await c.query('BEGIN'); await body(c); } finally { await c.query('ROLLBACK'); c.release(); }
}
async function validate(c: PoolClient) { await c.query('SET CONSTRAINTS ALL IMMEDIATE'); await c.query('SET CONSTRAINTS ALL DEFERRED'); }
async function fixture(c: PoolClient, exclusive = true, count = 2) {
  const building = randomUUID(), floor = randomUUID(), type = randomUUID(), room = randomUUID(), reservation = randomUUID(), stay = randomUUID(), actor = randomUUID();
  await c.query("INSERT INTO staff(id,name) VALUES($1,'合成住宿操作员')", [actor]);
  await c.query("INSERT INTO staff_role(staff_id,role) VALUES($1,'FRONT_DESK')", [actor]);
  await c.query("INSERT INTO building(id,name,key_mode) VALUES($1::uuid,$2,'NONE')", [building, syntheticLabel(building)]);
  await c.query("INSERT INTO floor(id,building_id,name) VALUES($1::uuid,$2,$3)", [floor, building, syntheticLabel(floor)]);
  await c.query("INSERT INTO room_type(id,name,default_bed_count,gender_policy) VALUES($1::uuid,$3,$2,'ANY')", [type, count, syntheticLabel(type)]);
  await c.query("INSERT INTO room(id,building_id,floor_id,room_type_id,number,kind) VALUES($1::uuid,$2,$3,$4,$5,'GUEST')", [room, building, floor, type, syntheticLabel(room)]);
  await c.query("INSERT INTO reservation(id,reference,source,mode,during) VALUES($1::uuid,$1::text,'FRONT_DESK','PERSON',$2)", [reservation, during]);
  await c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key) VALUES($1,$2,$3,$4,$5,'MALE')", [stay, reservation, room, during, exclusive]);
  const occupants: { id: string; person: string; member: string; bed: string }[] = [];
  for (let i = 0; i < count; i++) {
    const id = randomUUID(), person = randomUUID(), member = randomUUID(), bed = randomUUID();
    await c.query('INSERT INTO bed(id,room_id,label) VALUES($1,$2,$3)', [bed, room, `合成${i}床`]);
    await c.query("INSERT INTO person(id,name,gender) VALUES($1,'合成住客','MALE')", [person]);
    await c.query("INSERT INTO reservation_member(id,reservation_id,person_id,name_snapshot,gender_snapshot,during) VALUES($1,$2,$3,'合成住客','MALE',$4)", [member, reservation, person, during]);
    await c.query('INSERT INTO room_stay_occupant(id,room_stay_id,reservation_id,member_id,person_id,room_id,bed_id,during) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, stay, reservation, member, person, room, bed, during]);
    await c.query('INSERT INTO bed_hold(id,room_stay_id,room_id,bed_id,occupant_id,during,active) VALUES($1,$2,$3,$4,$5,$6,true)', [randomUUID(), stay, room, bed, exclusive ? null : id, during]);
    await c.query('INSERT INTO person_hold(id,occupant_id,person_id,during,active) VALUES($1,$2,$3,$4,true)', [randomUUID(), id, person, during]);
    occupants.push({ id, person, member, bed });
  }
  await validate(c); return { room, reservation, stay, actor, occupants };
}
async function checkIn(c: PoolClient, f: Awaited<ReturnType<typeof fixture>>, ids = f.occupants.map((o) => o.id)) {
  await c.query("UPDATE room_stay SET status='IN_HOUSE',actual_check_in_at='2099-01-01T02:00:00Z' WHERE id=$1", [f.stay]);
  await c.query("UPDATE room_stay_occupant SET actual_check_in_at='2099-01-01T02:00:00Z' WHERE id=ANY($1::uuid[])", [ids]); await validate(c);
}
async function releasePeople(c: PoolClient, f: Awaited<ReturnType<typeof fixture>>) {
  await c.query("UPDATE room_stay_occupant SET active=false,actual_check_out_at='2099-01-02T02:00:00Z',release_kind='CHECKED_OUT' WHERE room_stay_id=$1", [f.stay]);
  await c.query('UPDATE person_hold SET active=false WHERE occupant_id=ANY($1::uuid[])', [f.occupants.map((o) => o.id)]);
}
async function keep(c: PoolClient, f: Awaited<ReturnType<typeof fixture>>) {
  const event = randomUUID(); await c.query("INSERT INTO stay_event(id,room_stay_id,type,actor_id) VALUES($1,$2,'CAPACITY_RETAINED',$3)", [event, f.stay, f.actor]);
  await c.query("UPDATE room_stay SET status='RESERVED',actual_check_out_at='2099-01-02T02:00:00Z',capacity_retained=true,capacity_retention_event_id=$2 WHERE id=$1", [f.stay, event]); return event;
}
async function close(c: PoolClient, f: Awaited<ReturnType<typeof fixture>>) {
  await releasePeople(c, f); await c.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [f.stay]);
  await c.query("UPDATE room_stay SET status='CHECKED_OUT',actual_check_out_at='2099-01-02T02:00:00Z',release_kind='CHECKED_OUT' WHERE id=$1", [f.stay]); await validate(c);
}
async function checkoutEvent(c: PoolClient, f: Awaited<ReturnType<typeof fixture>>) {
  const event = randomUUID(); await c.query("INSERT INTO stay_event(id,room_stay_id,occupant_id,type,actor_id) VALUES($1,$2,$3,'CHECKED_OUT',$4)", [event, f.stay, f.occupants[0]!.id, f.actor]); return event;
}
describe('STAY-01–08 INV-F M3 PostgreSQL lifecycle constraints', () => {
  it('INV-F STAY-06 keeps immutable original dates and an anchored same-day empty interval', async () => isolated(async (c) => {
    const f = await fixture(c, false, 1); await checkIn(c, f);
    await c.query("UPDATE room_stay_occupant SET active=false,during='empty',empty_on='2099-01-01',actual_check_out_at='2099-01-01T03:00:00Z',release_kind='CHECKED_OUT' WHERE room_stay_id=$1", [f.stay]);
    await c.query('UPDATE person_hold SET active=false WHERE occupant_id=$1', [f.occupants[0]!.id]);
    await c.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [f.stay]);
    await c.query("UPDATE room_stay SET status='CHECKED_OUT',during='empty',empty_on='2099-01-01',actual_check_out_at='2099-01-01T03:00:00Z' WHERE id=$1", [f.stay]); await validate(c);
    expect((await c.query('SELECT original_during,during,empty_on::text AS day FROM room_stay WHERE id=$1', [f.stay])).rows[0]).toEqual({ original_during: during, during: 'empty', day: '2099-01-01' });
    await expect(c.query("UPDATE room_stay SET original_during='[2099-01-01,2099-01-02)' WHERE id=$1", [f.stay])).rejects.toThrow('ORIGINAL_PLAN_IMMUTABLE');
  }));
  it('STAY-02 INV-A retains explicit exclusive capacity after the last actual person leaves', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await releasePeople(c, f); await keep(c, f); await validate(c);
    expect((await c.query('SELECT id FROM bed_hold WHERE room_stay_id=$1 AND active', [f.stay])).rowCount).toBe(2);
    expect((await c.query('SELECT id FROM person_hold WHERE occupant_id=ANY($1::uuid[]) AND active', [f.occupants.map((o) => o.id)])).rowCount).toBe(0);
  }));
  it('STAY-02 INV-A rejects retained capacity without an explicit actor event', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await releasePeople(c, f);
    await c.query("UPDATE room_stay SET status='RESERVED',actual_check_out_at='2099-01-02T02:00:00Z',capacity_retained=true WHERE id=$1", [f.stay]); await expect(validate(c)).rejects.toThrow('CAPACITY_RETENTION_INVALID');
  }));
  it('STAY-02 INV-A never permits unused zero-person allocation via KEEP', async () => isolated(async (c) => {
    const f = await fixture(c); await c.query("UPDATE room_stay_occupant SET active=false,release_kind='UNUSED' WHERE room_stay_id=$1", [f.stay]);
    await c.query('UPDATE person_hold SET active=false WHERE occupant_id=ANY($1::uuid[])', [f.occupants.map((o) => o.id)]);
    const event = randomUUID(); await c.query("INSERT INTO stay_event(id,room_stay_id,type,actor_id) VALUES($1,$2,'CAPACITY_RETAINED',$3)", [event, f.stay, f.actor]);
    await c.query('UPDATE room_stay SET capacity_retained=true,capacity_retention_event_id=$2 WHERE id=$1', [f.stay, event]); await expect(validate(c)).rejects.toThrow('CAPACITY_RETENTION_INVALID');
  }));
  it('STAY-02 RES-04 refuses KEEP on a partially cancelled order', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await releasePeople(c, f); await keep(c, f); await c.query("UPDATE reservation SET status='PARTIALLY_CANCELLED' WHERE id=$1", [f.reservation]);
    await expect(validate(c)).rejects.toThrow('STAY_RESERVATION_MISMATCH');
  }));
  it('STAY-01 rejects parent RESERVED when an actual person remains open', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f, [f.occupants[0]!.id]); await c.query("UPDATE room_stay SET status='RESERVED' WHERE id=$1", [f.stay]);
    await expect(validate(c)).rejects.toThrow('ACTUAL_STAY_STATE_MISMATCH');
  }));
  it('STAY-01 accepts a former arrival leaving while a second person still waits', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f, [f.occupants[0]!.id]);
    await c.query("UPDATE room_stay_occupant SET active=false,actual_check_out_at='2099-01-02T02:00:00Z',release_kind='CHECKED_OUT' WHERE id=$1", [f.occupants[0]!.id]);
    await c.query('UPDATE person_hold SET active=false WHERE occupant_id=$1', [f.occupants[0]!.id]); await c.query("UPDATE room_stay SET status='RESERVED' WHERE id=$1", [f.stay]); await validate(c);
  }));
  it('STAY-07 preserves independent NO_SHOW without pretending it is cancellation', async () => isolated(async (c) => {
    const f = await fixture(c, false, 1); await c.query("UPDATE room_stay_occupant SET active=false,release_kind='NO_SHOW',release_reason='合成未到' WHERE room_stay_id=$1", [f.stay]);
    await c.query('UPDATE person_hold SET active=false WHERE occupant_id=$1', [f.occupants[0]!.id]); await c.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [f.stay]);
    await c.query("UPDATE room_stay SET status='NO_SHOW',release_kind='NO_SHOW',release_reason='合成未到' WHERE id=$1", [f.stay]); await validate(c);
  }));
  it('HK-01 STAY-02 permits one pending cleaning and preserves event source', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await close(c, f); const event = await checkoutEvent(c, f), task = randomUUID();
    await c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [task, f.room]);
    await c.query('INSERT INTO task_source(id,task_id,stay_event_id,room_stay_id,occupant_id) VALUES($1,$2,$3,$4,$5)', [randomUUID(), task, event, f.stay, f.occupants[0]!.id]); await validate(c);
    await expect(c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [randomUUID(), f.room])).rejects.toMatchObject({ code: '23505', constraint: 'task_one_open_cleaning_idx' });
  }));
  it('HK-01 rejects assigning cleaning source to another physical room', async () => isolated(async (c) => {
    const f = await fixture(c), other = await fixture(c); await checkIn(c, f); await close(c, f); const event = await checkoutEvent(c, f), task = randomUUID();
    await c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [task, other.room]);
    await c.query('INSERT INTO task_source(id,task_id,stay_event_id,room_stay_id,occupant_id) VALUES($1,$2,$3,$4,$5)', [randomUUID(), task, event, f.stay, f.occupants[0]!.id]);
    await expect(validate(c)).rejects.toThrow('TASK_SOURCE_MISMATCH');
  }));
  it('HK-01 disallows executing cleaning while actual occupants remain', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); const task = randomUUID();
    await c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [task, f.room]); await validate(c);
    await expect(async () => { await c.query("UPDATE task SET status='IN_PROGRESS' WHERE id=$1", [task]); await validate(c); }).rejects.toThrow('CLEANING_ROOM_OCCUPIED');
  }));
  it('KEY-02 KEY-09 keeps manual card identity and explicit pending-return reason', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); const card = randomUUID();
    await c.query("INSERT INTO key_card(id,room_stay_id,room_id,valid,issue_kind,source) VALUES($1,$2,$3,'[2099-01-01T02:00:00Z,2099-01-05T04:00:00Z)','NEW','MANUAL')", [card, f.stay, f.room]);
    await close(c, f); await c.query("UPDATE key_card SET return_required_at='2099-01-02T02:00:00Z',return_reason='CHECKOUT' WHERE id=$1", [card]); await validate(c);
    await expect(c.query("UPDATE key_card SET valid='[2099-01-01T02:00:00Z,2099-01-10T04:00:00Z)' WHERE id=$1", [card])).rejects.toThrow('CARD_FACT_IMMUTABLE');
  }));
  it('OPS-06 STAY-07 STAY-08 defaults to 22:00 no-show without automatic checkout', async () => isolated(async (c) => {
    expect((await c.query('SELECT no_show_enabled,no_show_local_time::text AS cutoff,overdue_auto_checkout_enabled,card_expiry_local_time FROM stay_settings')).rows[0]).toEqual({ no_show_enabled: true, cutoff: '22:00:00', overdue_auto_checkout_enabled: false, card_expiry_local_time: null });
  }));
});


async function movedHistory(c: PoolClient) {
  const f = await fixture(c, false, 1), target = await fixture(c, false, 1); await checkIn(c, f); await close(c, f);
  await c.query("UPDATE room_stay SET status='MOVED',release_kind='MOVED' WHERE id=$1", [f.stay]);
  await c.query("UPDATE room_stay_occupant SET release_kind='MOVED' WHERE id=$1", [f.occupants[0]!.id]);
  const next = randomUUID(), occupant = randomUUID();
  await c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,exclusive,gender_key,status,previous_stay_id,actual_check_in_at,actual_check_out_at,release_kind) VALUES($1,$2,$3,'empty',false,'MALE','CHECKED_OUT',$4,'2099-01-02T02:00:00Z','2099-01-02T03:00:00Z','CHECKED_OUT')", [next, f.reservation, target.room, f.stay]);
  const old = f.occupants[0]!;
  await c.query("INSERT INTO room_stay_occupant(id,room_stay_id,reservation_id,member_id,person_id,room_id,bed_id,during,active,actual_check_in_at,actual_check_out_at,release_kind,previous_occupant_id) VALUES($1,$2,$3,$4,$5,$6,$7,'empty',false,'2099-01-02T02:00:00Z','2099-01-02T03:00:00Z','CHECKED_OUT',$8)", [occupant, next, f.reservation, old.member, old.person, target.room, target.occupants[0]!.bed, old.id]);
  await validate(c); return { f, next, occupant, target };
}
describe('STAY-02–07 INV-F lifecycle history and both-side guards', () => {
  it('STAY-02 INV-A retained exclusive capacity still rejects a newly added bed without a hold', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await releasePeople(c, f); await keep(c, f); await validate(c);
    await c.query("INSERT INTO bed(id,room_id,label) VALUES($1,$2,'合成新增床')", [randomUUID(), f.room]); await expect(validate(c)).rejects.toThrow('EXCLUSIVE_BED_COVERAGE');
  }));
  it('STAY-02 INV-A retained capacity checks the former occupant UPDATE side', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await releasePeople(c, f); await keep(c, f); await validate(c);
    await c.query("UPDATE room_stay_occupant SET release_kind='UNUSED' WHERE room_stay_id=$1", [f.stay]); await expect(validate(c)).rejects.toThrow('CAPACITY_RETENTION_INVALID');
  }));
  it('STAY-02 INV-A shared lodging cannot claim retained exclusive capacity', async () => isolated(async (c) => {
    const f = await fixture(c, false, 1); await checkIn(c, f); await releasePeople(c, f);
    await c.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [f.stay]); await keep(c, f); await expect(validate(c)).rejects.toThrow('CAPACITY_RETENTION_INVALID');
  }));
  it('INV-F STAY-06 rejects an unanchored empty history with no actual evidence', async () => isolated(async (c) => {
    const f = await fixture(c); await expect(c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,status,exclusive,gender_key) VALUES($1,$2,$3,'empty','UNUSED',true,'MALE')", [randomUUID(), f.reservation, f.room])).rejects.toThrow('EMPTY_DATE_REQUIRED');
  }));
  it('INV-F STAY-06 rejects an empty date on a nonempty planned segment', async () => isolated(async (c) => {
    const f = await fixture(c); await expect(c.query("UPDATE room_stay_occupant SET empty_on='2099-01-01' WHERE id=$1", [f.occupants[0]!.id])).rejects.toThrow('EMPTY_DATE_MISMATCH');
  }));
  it('STAY-04 INV-F retains a same-day linked personal move and original bed identity', async () => isolated(async (c) => {
    const { f, occupant } = await movedHistory(c);
    expect((await c.query('SELECT previous_occupant_id,empty_on::text AS day FROM room_stay_occupant WHERE id=$1', [occupant])).rows[0]).toEqual({ previous_occupant_id: f.occupants[0]!.id, day: '2099-01-02' });
    await expect(c.query('UPDATE room_stay_occupant SET bed_id=$2 WHERE id=$1', [occupant, f.occupants[0]!.bed])).rejects.toThrow('OCCUPANT_IDENTITY_IMMUTABLE');
  }));
  it('STAY-04 STAY-05 cannot relabel a moved individual as unused', async () => isolated(async (c) => {
    const { f } = await movedHistory(c); await expect(c.query("UPDATE room_stay_occupant SET release_kind='UNUSED' WHERE id=$1", [f.occupants[0]!.id])).rejects.toThrow('MOVED_HISTORY_REQUIRED');
  }));
  it('STAY-04 STAY-05 cannot relabel an orphan moved stay as unused either', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await close(c, f);
    await c.query("UPDATE room_stay SET status='MOVED',release_kind='MOVED' WHERE id=$1", [f.stay]); await validate(c);
    await expect(async () => { await c.query("UPDATE room_stay SET status='UNUSED',release_kind='UNUSED' WHERE id=$1", [f.stay]); await validate(c); }).rejects.toThrow('MOVED_HISTORY_REQUIRED');
  }));
  it('STAY-04 INV-F rejects a predecessor from another reservation', async () => isolated(async (c) => {
    const f = await fixture(c), other = await fixture(c); const id = randomUUID();
    await c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,status,exclusive,gender_key,previous_stay_id) VALUES($1,$2,$3,$4,'REPLACED',true,'MALE',$5)", [id, other.reservation, other.room, during, f.stay]);
    await expect(validate(c)).rejects.toThrow('STAY_PREDECESSOR_INVALID');
  }));
  it('STAY-04 INV-F refuses a self-referencing history chain', async () => isolated(async (c) => {
    const f = await fixture(c); const id = randomUUID();
    await c.query("INSERT INTO room_stay(id,reservation_id,room_id,during,status,exclusive,gender_key,previous_stay_id) VALUES($1,$2,$3,$4,'REPLACED',true,'MALE',$1)", [id, f.reservation, f.room, during]); await expect(validate(c)).rejects.toThrow('STAY_PREDECESSOR_INVALID');
  }));
  it('STAY-04 INV-F validates chronological movement when actual timestamps are changed', async () => isolated(async (c) => {
    const { occupant } = await movedHistory(c);
    await c.query("UPDATE room_stay_occupant SET actual_check_in_at='2099-01-02T01:00:00Z' WHERE id=$1", [occupant]); await expect(validate(c)).rejects.toThrow('OCCUPANT_PREDECESSOR_INVALID');
  }));
  it('STAY-05 HK-01 checkout correction leaves the completed cleaning and its immutable source', async () => isolated(async (c) => {
    const f = await fixture(c); await checkIn(c, f); await close(c, f); const event = await checkoutEvent(c, f), task = randomUUID(), source = randomUUID();
    await c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [task, f.room]);
    await c.query('INSERT INTO task_source(id,task_id,stay_event_id,room_stay_id,occupant_id) VALUES($1,$2,$3,$4,$5)', [source, task, event, f.stay, f.occupants[0]!.id]);
    await c.query("UPDATE task SET status='DONE',completed_at='2099-01-02T04:00:00Z',completed_by=$2 WHERE id=$1", [task, f.actor]); await validate(c);
    await c.query("UPDATE room_stay_occupant SET release_kind='UNUSED',release_reason='合成更正' WHERE room_stay_id=$1", [f.stay]);
    await c.query("UPDATE room_stay SET status='UNUSED',release_kind='UNUSED',release_reason='合成更正' WHERE id=$1", [f.stay]); await validate(c);
    expect((await c.query('SELECT status FROM task WHERE id=$1', [task])).rows[0]).toEqual({ status: 'DONE' });
    await expect(c.query('DELETE FROM task_source WHERE id=$1', [source])).rejects.toThrow('HISTORY_APPEND_ONLY');
  }));
  it('KEY-09 STAY-07 no-show cannot silently free a stay with an issued card', async () => isolated(async (c) => {
    const f = await fixture(c, false, 1);
    await c.query("INSERT INTO key_card(id,room_stay_id,room_id,valid,issue_kind,source) VALUES($1,$2,$3,'[2099-01-01T02:00:00Z,2099-01-05T04:00:00Z)','NEW','MANUAL')", [randomUUID(), f.stay, f.room]);
    await c.query("UPDATE room_stay_occupant SET active=false,release_kind='NO_SHOW' WHERE room_stay_id=$1", [f.stay]);
    await c.query('UPDATE person_hold SET active=false WHERE occupant_id=$1', [f.occupants[0]!.id]); await c.query('UPDATE bed_hold SET active=false WHERE room_stay_id=$1', [f.stay]);
    await c.query("UPDATE room_stay SET status='NO_SHOW',release_kind='NO_SHOW' WHERE id=$1", [f.stay]); await expect(validate(c)).rejects.toThrow('CARD_RETURN_REQUIRED');
  }));
  it.each(['NO_SHOW', 'OVERDUE'] as const)('OPS-06 STAY-07 STAY-08 appends %s APPLIED after an earlier outcome but never duplicates it', async (rule) => isolated(async (c) => {
    const f = await fixture(c); const first = rule === 'NO_SHOW' ? 'BLOCKED' : 'NOTIFIED';
    await c.query("INSERT INTO stay_rule_execution(id,rule,subject_kind,subject_id,business_date,settings_version,outcome) VALUES($1,$3,'STAY',$2,'2099-01-01',1,$4)", [randomUUID(), f.stay, rule, first]);
    await c.query("INSERT INTO stay_rule_execution(id,rule,subject_kind,subject_id,business_date,settings_version,outcome) VALUES($1,$3,'STAY',$2,'2099-01-01',2,'APPLIED')", [randomUUID(), f.stay, rule]);
    expect((await c.query('SELECT id FROM stay_rule_execution WHERE subject_id=$1', [f.stay])).rowCount).toBe(2);
    await expect(c.query("INSERT INTO stay_rule_execution(id,rule,subject_kind,subject_id,business_date,settings_version,outcome) VALUES($1,$3,'STAY',$2,'2099-01-01',3,'APPLIED')", [randomUUID(), f.stay, rule])).rejects.toMatchObject({ code: '23505' });
  }));
});

async function committedFixture() {
  const c = await handle.pool.connect();
  try { await c.query('BEGIN'); const f = await fixture(c); await c.query('COMMIT'); return f; }
  catch (error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
}
describe('HK-01 INV-G M3 independent PostgreSQL connections', () => {
  it('HK-01 INV-G five independent connections create exactly one unfinished cleaning task', async () => {
    const f = await committedFixture(); const connections = await Promise.all(Array.from({ length: 5 }, () => handle.pool.connect()));
    try {
      const pids = await Promise.all(connections.map(async (c) => (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid)); expect(new Set(pids).size).toBe(5);
      const results = await Promise.all(connections.map(async (c) => {
        try { await c.query('BEGIN'); await c.query("SET LOCAL statement_timeout='5s'"); await c.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [randomUUID(), f.room]); await c.query('COMMIT'); return { ok: true as const }; }
        catch (error) { await c.query('ROLLBACK'); return { ok: false as const, error }; }
      }));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const failed = results.filter((r) => !r.ok); expect(failed).toHaveLength(4);
      for (const r of failed) expect(r.error).toMatchObject({ code: '23505', constraint: 'task_one_open_cleaning_idx' });
    } finally { for (const c of connections) c.release(); }
  });
  it('HK-01 INV-G different rooms create cleaning tasks without serializing through a global row', async () => {
    const a = await committedFixture(), b = await committedFixture(); const first = await handle.pool.connect(), second = await handle.pool.connect();
    try {
      await first.query('BEGIN'); await second.query('BEGIN'); await first.query("SET LOCAL statement_timeout='1s'"); await second.query("SET LOCAL statement_timeout='1s'");
      await first.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [randomUUID(), a.room]); await validate(first);
      await second.query("INSERT INTO task(id,room_id,type) VALUES($1,$2,'CLEANING')", [randomUUID(), b.room]); await validate(second);
      await second.query('COMMIT'); await first.query('COMMIT');
    } finally { await first.query('ROLLBACK'); await second.query('ROLLBACK'); first.release(); second.release(); }
  });
});

it('HK-01 direct insertion cannot claim completed cleaning while guests still occupy the room', async () => isolated(async (c) => {
  const f = await fixture(c); await checkIn(c, f);
  await expect(async () => { await c.query("INSERT INTO task(id,room_id,type,status,completed_at,completed_by) VALUES($1,$2,'CLEANING','DONE',now(),$3)", [randomUUID(), f.room, f.actor]); await validate(c); }).rejects.toThrow('CLEANING_ROOM_OCCUPIED');
}));
