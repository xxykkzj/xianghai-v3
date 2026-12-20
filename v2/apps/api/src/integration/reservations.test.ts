import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { ApiErrorSchema, DraftResponseSchema, OperationReceiptSchema, ReservationResponseSchema } from '@hms/contracts';
import { createDevelopmentApplication } from '../dev-application.js';
const origin = 'http://127.0.0.1:5173';
const staff = { admin: '00000000-0000-4000-8000-000000000001', front: '00000000-0000-4000-8000-000000000002', cleaner: '00000000-0000-4000-8000-000000000003' };
const personalData = integrationPersonalDataConfig();
type Identity = { cookie: string; csrf: string };
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>; let admin: Identity; let front: Identity;
async function login(staffId: string): Promise<Identity> {
  const response = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId } });
  expect(response.statusCode).toBe(201);
  return { cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '), csrf: response.json<{ csrfToken: string }>().csrfToken };
}
function write(url: string, payload: object, who = front, method: 'POST' | 'PUT' = 'POST', key: string = randomUUID()) { return app.app.inject({ method, url: `/api${url}`, payload, headers: { cookie: who.cookie, origin, 'x-csrf-token': who.csrf, 'idempotency-key': key } }); }
function read(url: string, who = front) { return app.app.inject({ url: `/api${url}`, headers: { cookie: who.cookie } }); }
const during = { from: '2099-10-02', to: '2099-10-04' };
function draftPayload(count = 3, document = false) { return { source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, remarks: '合成数据', members: Array.from({ length: count }, (_, i) => ({ id: randomUUID(), personId: null, name: `合成访客${i + 1}`, gender: 'MALE', phone: null, document: document && i === 0 ? { action: 'SET', type: 'PASSPORT', number: 'E00000001' } : { action: 'CLEAR' } })) }; }
async function draft(count = 3, document = false) { const id = randomUUID(); const payload = draftPayload(count, document); const result = await write(`/reservation-drafts/${id}`, { expectedVersion: 0, payload }, front, 'PUT'); expect(result.statusCode, result.body).toBe(200); return DraftResponseSchema.parse(result.json()).draft; }
async function create(count = 3, document = false) { const d = await draft(count, document); const result = await write('/reservations', { draftId: d.id, draftVersion: d.version }); expect(result.statusCode, result.body).toBe(201); return { draft: d, reservation: ReservationResponseSchema.parse(result.json()).reservation }; }
beforeAll(async () => { app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-reservation-session-key-32-bytes', personalData }); admin = await login(staff.admin); front = await login(staff.front); });
afterAll(async () => { await app?.close(); });
describe('M2 authenticated reservation workflows on real PostgreSQL', () => {
  it('RES-07 IDC-04 INV-K: 500-person server draft refresh restores masked data; other staff and housekeeping cannot read it', async () => {
    const d = await draft(500, true); expect(d.payload.members).toHaveLength(500); expect(d.payload.members[0]?.document).toMatchObject({ protected: true });
    const refresh = await read(`/reservation-drafts/${d.id}`); expect(refresh.statusCode, refresh.body).toBe(200); expect(DraftResponseSchema.parse(refresh.json()).draft).toEqual(d);
    expect(refresh.body).not.toContain('E00000001');
    expect((await read(`/reservation-drafts/${d.id}`, admin)).statusCode).toBe(404);
    expect((await read(`/reservation-drafts/${d.id}`, await login(staff.cleaner))).statusCode).toBe(403);
    const stored = await app.runtime.db.selectFrom('reservation_draft').selectAll().where('id', '=', d.id).executeTakeFirstOrThrow();
    expect(JSON.stringify(stored)).not.toContain('E00000001'); expect(JSON.stringify(stored)).not.toContain('合成访客');
    const clear = await sql<{ amount: string }>`select count(*) amount from idempotency where response::text like ${'%E00000001%'}`.execute(app.runtime.db); expect(Number(clear.rows[0]?.amount)).toBe(0);
  });
  it('RES-01 RES-06 INV-G: same-key concurrent create makes one order; same draft cannot be duplicated under a new key', async () => {
    const d = await draft(); const key = randomUUID(); const body = { draftId: d.id, draftVersion: d.version };
    const results = await Promise.all([write('/reservations', body, front, 'POST', key), write('/reservations', body, front, 'POST', key)]);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201]); expect(results[0]!.json()).toEqual(results[1]!.json());
    const reservation = ReservationResponseSchema.parse(results[0]!.json()).reservation; expect(reservation.members).toHaveLength(3); expect(reservation.unassignedMemberIds).toHaveLength(3);
    const repeated = await write('/reservations', body); expect(repeated.statusCode, repeated.body).toBe(200); expect(ReservationResponseSchema.parse(repeated.json()).reservation.id).toBe(reservation.id);
    expect(await app.runtime.db.selectFrom('audit_event').select('id').where('entity_id', '=', reservation.id).where('action', '=', 'reservation.created').execute()).toHaveLength(1);
    const receipt = await read(`/reservation-operations/${key}`); expect(receipt.statusCode).toBe(200); expect(receipt.json()).toMatchObject({ state: 'COMPLETED', status: 201, body: results[0]!.json() });
    expect((await read(`/reservation-operations/${key}`, admin)).json()).toEqual({ state: 'NOT_FOUND' });
  });
  it('IDC-02 RES-01: same name without reliable identity stays separate, same document reuses the stable person without plaintext receipt', async () => {
    const a = await create(1); const b = await create(1); expect(a.reservation.members[0]!.personId).not.toBe(b.reservation.members[0]!.personId);
    const c = await create(1, true); const d = await create(1, true); expect(c.reservation.members[0]!.personId).toBe(d.reservation.members[0]!.personId);
    expect(JSON.stringify(c.reservation)).not.toContain('E00000001');
  });
});

async function room(beds = 4, keyMode: 'NONE' | 'MANUAL' | 'DEVICE' = 'NONE') {
  const suffix = randomUUID().slice(0, 8); const buildingId = randomUUID(); const floorId = randomUUID(); const roomTypeId = randomUUID(); const roomId = randomUUID();
  await app.runtime.db.transaction().execute(async (db) => {
    await db.insertInto('building').values({ id: buildingId, name: `合成散客楼${suffix}`, key_mode: keyMode }).execute();
    await db.insertInto('floor').values({ id: floorId, building_id: buildingId, name: `合成层${suffix}` }).execute();
    await db.insertInto('room_type').values({ id: roomTypeId, name: `合成房型${suffix}`, default_bed_count: beds, gender_policy: 'ANY' }).execute();
    await db.insertInto('room').values({ id: roomId, building_id: buildingId, floor_id: floorId, room_type_id: roomTypeId, number: `X${suffix}`, kind: 'GUEST' }).execute();
    await db.insertInto('bed').values(Array.from({ length: beds }, (_, i) => ({ id: randomUUID(), room_id: roomId, label: `${i + 1}号床` }))).execute();
  }); return { id: roomId, version: 1, floorId };
}
async function saveInput(payload: ReturnType<typeof draftPayload>) {
  const id = randomUUID(); const response = await write(`/reservation-drafts/${id}`, { expectedVersion: 0, payload }, front, 'PUT');
  expect(response.statusCode, response.body).toBe(200); return DraftResponseSchema.parse(response.json()).draft;
}
async function createFromInput(payload: ReturnType<typeof draftPayload>) {
  const d = await saveInput(payload); const response = await write('/reservations', { draftId: d.id, draftVersion: d.version });
  expect(response.statusCode, response.body).toBe(201); return ReservationResponseSchema.parse(response.json()).reservation;
}
async function walkInInput(keyMode: 'NONE' | 'MANUAL') {
  const { businessDateAt } = await import('@hms/domain'); const today = businessDateAt(new Date()); const end = new Date(`${today}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 2);
  const payload = { ...draftPayload(2), source: 'WALK_IN', during: { from: today, to: end.toISOString().slice(0, 10) } }; const d = await saveInput(payload); const r = await room(4, keyMode);
  return { today, d, r, payload, body: { draftId: d.id, draftVersion: d.version, placements: [{ clientId: randomUUID(), roomId: r.id, roomVersion: r.version, during: payload.during, mode: 'PERSON', allocationMode: 'EXCLUSIVE', memberIds: payload.members.map((m) => m.id) }] } };
}
async function reservationWriteSnapshot() {
  return (await sql`select
    (select count(*) from reservation) reservations, (select count(*) from person) people,
    (select count(*) from person_identity) identities, (select count(*) from reservation_member) members,
    (select count(*) from reservation_event) events, (select count(*) from room_stay) stays,
    (select count(*) from room_stay_occupant) occupants, (select count(*) from bed_hold) beds,
    (select count(*) from person_hold) holds, (select count(*) from audit_event) audits,
    (select count(*) from outbox) outbox, (select count(*) from m0_jobs.job) jobs`.execute(app.runtime.db)).rows;
}
async function reservationWriteFault(stage: 'outbox' | 'idempotency', key: string, draftId: string, code: '40P01' | '40001' | 'XX000') {
  const name = `hms028_fault_${randomUUID().replaceAll('-', '')}`, sequence = `${name}_calls`;
  const table = sql.id('public', stage), fn = sql.id('public', name), calls = sql.id('public', sequence);
  const disable = async () => { await sql`drop trigger if exists ${sql.id(name)} on ${table}`.execute(app.runtime.db); };
  const close = async () => {
    try { await disable(); } finally {
      try { await sql`drop function if exists ${fn}()`.execute(app.runtime.db); }
      finally { await sql`drop sequence if exists ${calls}`.execute(app.runtime.db); }
    }
  };
  try {
    await sql`create sequence ${calls}`.execute(app.runtime.db);
    await sql`create function ${fn}() returns trigger language plpgsql as $$
      declare order_id uuid;
      begin
        select reservation_id into order_id from reservation_draft where id = TG_ARGV[1]::uuid;
        if order_id is null
          or not exists(select 1 from reservation where id = order_id)
          or not exists(select 1 from reservation_member where reservation_id = order_id)
          or not exists(select 1 from audit_event where entity_id = order_id::text and action = 'reservation.created') then
          raise exception using errcode = 'XX000', message = 'HMS028_PARTIAL_WRITE_MISSING';
        end if;
        if TG_ARGV[4] = 'idempotency' and not exists(
          select 1 from outbox o join m0_jobs.job j on j.data->>'eventId' = o.id::text
          where o.payload->>'operationKey' = TG_ARGV[0] and j.name = TG_ARGV[5]) then
          raise exception using errcode = 'XX000', message = 'HMS028_LATE_WRITES_MISSING';
        end if;
        perform nextval(TG_ARGV[3]::regclass);
        raise exception using errcode = TG_ARGV[2], message = 'HMS028_SYNTHETIC_SQL_FAILURE',
          detail = 'synthetic database fault details must not reach HTTP';
      end;
    $$`.execute(app.runtime.db);
    const condition = stage === 'outbox' ? sql`new.payload->>'operationKey' = ${sql.lit(key)}` : sql`new.key = ${sql.lit(key)}`;
    await sql`create trigger ${sql.id(name)} before insert on ${table} for each row when (${condition})
      execute function ${fn}(${sql.lit(key)}, ${sql.lit(draftId)}, ${sql.lit(code)}, ${sql.lit(`public.${sequence}`)}, ${sql.lit(stage)}, ${sql.lit(app.runtime.outboxQueue)})`.execute(app.runtime.db);
    return { disable, close, count: async () => Number((await sql<{ amount: string }>`select case when is_called then last_value else 0 end amount from ${calls}`.execute(app.runtime.db)).rows[0]!.amount) };
  } catch (error) { await close(); throw error; }
}
describe('M2 reservation rollback and editable protected drafts', () => {
  for (const code of ['40P01', '40001'] as const) {
    it(`RES-01 RES-06 INV-G/H: native ${code} inside the savepoint rolls back writes and preserves the same UUID refusal`, async () => {
      const d = await draft(2), key = randomUUID(), body = { draftId: d.id, draftVersion: d.version };
      const before = await reservationWriteSnapshot(), fault = await reservationWriteFault('outbox', key, d.id, code);
      try {
        const response = await write('/reservations', body, front, 'POST', key);
        expect(response.statusCode, response.body).toBe(409);
        const failure = ApiErrorSchema.parse(response.json());
        expect(failure).toMatchObject({ code: 'RESERVATION_CONCURRENT_WRITE', message: '有其他操作同时进行，本次未保存，请刷新后核对再办理。' });
        expect(response.body).not.toContain('HMS028_SYNTHETIC_SQL_FAILURE'); expect(response.body).not.toContain('synthetic database fault details');
        expect(await fault.count()).toBe(1);
        expect(await reservationWriteSnapshot()).toEqual(before);
        expect(DraftResponseSchema.parse((await read(`/reservation-drafts/${d.id}`)).json()).draft).toEqual(d);
        const receipt = OperationReceiptSchema.parse((await read(`/reservation-operations/${key}`)).json());
        expect(receipt).toEqual({ state: 'COMPLETED', status: 409, body: failure });
        expect(await app.runtime.db.selectFrom('idempotency').select(['status_code', 'response']).where('actor_id', '=', staff.front).where('key', '=', key).execute()).toEqual([{ status_code: 409, response: failure }]);
        await fault.disable();
        const replay = await write('/reservations', body, front, 'POST', key);
        expect(replay.statusCode).toBe(409); expect(replay.json()).toEqual(failure); expect(await fault.count()).toBe(1);
        expect(await reservationWriteSnapshot()).toEqual(before);
        expect((await write('/reservations', { ...body, draftVersion: body.draftVersion + 1 }, front, 'POST', key)).json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
        expect(OperationReceiptSchema.parse((await read(`/reservation-operations/${key}`)).json())).toEqual(receipt);
      } finally { await fault.close(); }
    });
    it(`RES-01 RES-06 INV-G/H: late native ${code} fully rolls back and returns refusal without inventing a receipt`, async () => {
      const d = await draft(2), key = randomUUID(), body = { draftId: d.id, draftVersion: d.version };
      const before = await reservationWriteSnapshot(), fault = await reservationWriteFault('idempotency', key, d.id, code);
      try {
        const response = await write('/reservations', body, front, 'POST', key);
        expect(response.statusCode, response.body).toBe(409);
        expect(ApiErrorSchema.parse(response.json())).toMatchObject({ code: 'RESERVATION_CONCURRENT_WRITE', message: '有其他操作同时进行，本次未保存，请刷新后核对再办理。' });
        expect(await fault.count()).toBe(1); expect(await reservationWriteSnapshot()).toEqual(before);
        expect(DraftResponseSchema.parse((await read(`/reservation-drafts/${d.id}`)).json()).draft).toEqual(d);
        expect(await app.runtime.db.selectFrom('idempotency').select('key').where('key', '=', key).execute()).toHaveLength(0);
        expect(OperationReceiptSchema.parse((await read(`/reservation-operations/${key}`)).json())).toEqual({ state: 'NOT_FOUND' });
        await fault.disable();
        const saved = await write('/reservations', body, front, 'POST', key);
        expect(saved.statusCode, saved.body).toBe(201); const reservation = ReservationResponseSchema.parse(saved.json()).reservation;
        const replay = await write('/reservations', body, front, 'POST', key);
        expect(replay.statusCode).toBe(201); expect(replay.json()).toEqual(saved.json()); expect(await fault.count()).toBe(1);
        expect(OperationReceiptSchema.parse((await read(`/reservation-operations/${key}`)).json())).toEqual({ state: 'COMPLETED', status: 201, body: saved.json() });
        expect(await app.runtime.db.selectFrom('reservation').select('id').where('id', '=', reservation.id).execute()).toHaveLength(1);
      } finally { await fault.close(); }
    });
  }
  it('INV-G/H: native XX000 stays HTTP 500 with safe unknown-result wording, not a concurrency refusal', async () => {
    const d = await draft(2), key = randomUUID(), body = { draftId: d.id, draftVersion: d.version };
    const before = await reservationWriteSnapshot(), fault = await reservationWriteFault('outbox', key, d.id, 'XX000');
    try {
      const response = await write('/reservations', body, front, 'POST', key);
      expect(response.statusCode, response.body).toBe(500);
      expect(ApiErrorSchema.parse(response.json())).toMatchObject({ code: 'INTERNAL_ERROR', message: '服务暂时无法完成请求，请凭请求编号联系管理员并刷新核对。' });
      for (const privateText of ['XX000', 'HMS028_SYNTHETIC_SQL_FAILURE', 'synthetic database fault details', '本次未保存']) expect(response.body).not.toContain(privateText);
      expect(await fault.count()).toBe(1); expect(await reservationWriteSnapshot()).toEqual(before);
      expect(DraftResponseSchema.parse((await read(`/reservation-drafts/${d.id}`)).json()).draft).toEqual(d);
      expect(await app.runtime.db.selectFrom('idempotency').select('key').where('key', '=', key).execute()).toHaveLength(0);
      expect(OperationReceiptSchema.parse((await read(`/reservation-operations/${key}`)).json())).toEqual({ state: 'NOT_FOUND' });
    } finally { await fault.close(); }
  });
  it('RES-03 RES-07: consumed creation draft and version-bound edit draft cannot be confused or replay a stale edit', async () => {
    const initial = await create(2, true); const r = initial.reservation;
    expect(DraftResponseSchema.parse((await read(`/reservation-drafts/${initial.draft.id}`)).json()).draft).toMatchObject({ reservationId: r.id, reservationVersion: null });
    const editId = randomUUID(); const edit = await write(`/reservations/${r.id}/draft`, { draftId: editId, expectedVersion: r.version });
    expect(edit.statusCode, edit.body).toBe(200); const d = DraftResponseSchema.parse(edit.json()).draft;
    expect(d.reservationVersion).toBe(r.version); expect(edit.body).not.toContain('E00000001');
    const payload = { ...d.payload, remarks: '合成编辑备注', members: d.payload.members.map((m) => ({ ...m, document: { action: 'KEEP' as const } })) };
    const saved = await write(`/reservation-drafts/${editId}`, { expectedVersion: d.version, payload }, front, 'PUT');
    expect(saved.statusCode, saved.body).toBe(200); const version = DraftResponseSchema.parse(saved.json()).draft.version;
    const changed = await write(`/reservations/${r.id}`, { expectedVersion: r.version, draftId: editId, draftVersion: version }, front, 'PUT');
    expect(changed.statusCode, changed.body).toBe(200); const after = ReservationResponseSchema.parse(changed.json()).reservation;
    expect(after.remarks).toBe('合成编辑备注'); expect(after.members.map((m) => m.personId)).toEqual(r.members.map((m) => m.personId));
    expect((await write(`/reservations/${r.id}`, { expectedVersion: r.version, draftId: editId, draftVersion: version }, front, 'PUT')).statusCode).toBe(409);
    expect((await write(`/reservations/${r.id}`, { expectedVersion: after.version, draftId: initial.draft.id, draftVersion: initial.draft.version }, front, 'PUT')).statusCode).toBe(409);
  });
  it('IDC-04 RES-07: invalid certificate points to its row without leaking the supplied number', async () => {
    const payload = draftPayload(3); const raw = '110101199001010011'; payload.members[1]!.document = { action: 'SET', type: 'CN_ID', number: raw };
    const response = await write(`/reservation-drafts/${randomUUID()}`, { expectedVersion: 0, payload }, front, 'PUT');
    expect(response.statusCode, response.body).toBe(400); expect(response.json()).toMatchObject({ code: 'IDENTITY_INVALID', details: { memberId: payload.members[1]!.id, rowNumber: 2 } }); expect(response.body).not.toContain(raw);
  });
  it('RES-06 INV-G: an operation UUID cannot be reused on another reservation command', async () => {
    const d = await draft(1); const key = randomUUID(); const response = await write('/reservations', { draftId: d.id, draftVersion: d.version }, front, 'POST', key); expect(response.statusCode).toBe(201);
    const r = ReservationResponseSchema.parse(response.json()).reservation;
    const reused = await write(`/reservations/${r.id}/allocation/preview`, { expectedVersion: r.version, placements: [] }, front, 'POST', key);
    expect(reused.statusCode, reused.body).toBe(409); expect(reused.json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' }); expect((await read(`/reservation-operations/${key}`)).json()).toMatchObject({ body: response.json() });
  });
  it('C2 RES-01 ALLOC-02: room-block roster overlaps warn in both orders and never create a person hold', async () => {
    const payload = draftPayload(1, true); payload.members[0]!.document = { action: 'SET', type: 'PASSPORT', number: `E${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}` };
    const team = await createFromInput({ ...payload, mode: 'ROOM_BLOCK', source: 'TEAM' });
    const other = await createFromInput({ ...payload, members: payload.members.map((m) => ({ ...m, id: randomUUID() })) });
    expect(other.warnings.some((w) => w.kind === 'ROSTER_OVERLAP' && w.reservationId === team.id)).toBe(true);
    const teamRefreshed = ReservationResponseSchema.parse((await read(`/reservations/${team.id}`)).json()).reservation;
    expect(teamRefreshed.warnings.some((w) => w.kind === 'ROSTER_OVERLAP' && w.reservationId === other.id)).toBe(true);
    expect(await app.runtime.db.selectFrom('person_hold').selectAll().where('person_id', '=', team.members[0]!.personId).execute()).toHaveLength(0);
  });
  it('RES-02 INV-G: NONE walk-in commits one order, holds, actual stay, receipt, audit and outbox together', async () => {
    const { today, r, payload, body } = await walkInInput('NONE'); const key = randomUUID();
    const [one, two] = await Promise.all([write('/walk-ins', body, front, 'POST', key), write('/walk-ins', body, front, 'POST', key)]);
    expect(one.statusCode, one.body).toBe(201); expect(two.json()).toEqual(one.json()); const order = ReservationResponseSchema.parse(one.json()).reservation;
    expect(order.stays).toHaveLength(1); expect(order.stays[0]).toMatchObject({ status: 'IN_HOUSE', memberIds: expect.arrayContaining(payload.members.map((m) => m.id)) });
    expect(await app.runtime.db.selectFrom('bed_hold').select('id').where('room_stay_id', '=', order.stays[0]!.id).where('active', '=', true).execute()).toHaveLength(4);
    expect((await read(`/rooms/${r.id}?date=${today}`)).json<{ room: { state: unknown } }>().room.state).toMatchObject({ baseState: 'IN_HOUSE', people: 2, heldBeds: 4 });
    expect(await app.runtime.db.selectFrom('audit_event').select('id').where('action', '=', 'reservation.walk_in').where('entity_id', '=', order.id).execute()).toHaveLength(1);
    expect((await sql<{ amount: string }>`select count(*) amount from outbox where topic='reservation.walk_in' and payload->>'entityId'=${order.id}`.execute(app.runtime.db)).rows[0]?.amount).toBe('1');
  });
  it('RES-02 KEY-02: an unready card rolls back all business writes and same-key retry keeps the refusal', async () => {
    const { d, r, body } = await walkInInput('MANUAL'); const snapshot = () => sql`select (select count(*) from reservation) reservations,(select count(*) from person) people,(select count(*) from reservation_event) events,(select count(*) from audit_event) audits,(select count(*) from outbox) outbox`.execute(app.runtime.db);
    const before = await snapshot(); const key = randomUUID(); const rejected = await write('/walk-ins', body, front, 'POST', key);
    expect(rejected.statusCode, rejected.body).toBe(409); expect(rejected.json()).toMatchObject({ code: 'CARD_NOT_READY' });
    expect((await snapshot()).rows).toEqual(before.rows); expect(await app.runtime.db.selectFrom('room_stay').select('id').where('room_id', '=', r.id).execute()).toHaveLength(0);
    expect(DraftResponseSchema.parse((await read(`/reservation-drafts/${d.id}`)).json()).draft.reservationId).toBeNull(); expect((await write('/walk-ins', body, front, 'POST', key)).json()).toEqual(rejected.json());
  });
});

it('INV-03 INV-04 RES-02: an overdue actual stay blocks present closure and check-in but does not extend planned future holds', async () => {
  const { today, r, body } = await walkInInput('NONE');
  const checked = await write('/walk-ins', body); expect(checked.statusCode, checked.body).toBe(201); const current = ReservationResponseSchema.parse(checked.json()).reservation;
  const yesterdayDate = new Date(`${today}T00:00:00Z`); yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1); const yesterday = yesterdayDate.toISOString().slice(0, 10); const oldRange = `[${yesterday},${today})`;
  await app.runtime.db.transaction().execute(async (db) => {
    await db.updateTable('reservation').set({ during: oldRange }).where('id', '=', current.id).execute();
    await db.updateTable('reservation_member').set({ during: oldRange }).where('reservation_id', '=', current.id).execute();
    await db.updateTable('room_stay').set({ during: oldRange, actual_check_in_at: new Date(`${yesterday}T02:00:00Z`) }).where('reservation_id', '=', current.id).execute();
    await db.updateTable('room_stay_occupant').set({ during: oldRange, actual_check_in_at: new Date(`${yesterday}T02:00:00Z`) }).where('reservation_id', '=', current.id).execute();
    await db.updateTable('bed_hold').set({ during: oldRange }).where('room_id', '=', r.id).execute();
    await db.updateTable('person_hold').set({ during: oldRange }).where('person_id', 'in', current.members.map((m) => m.personId)).execute();
  });
  expect((await read(`/rooms/${r.id}?date=${today}`)).json<{room:{state:unknown}}>().room.state).toMatchObject({ baseState: 'IN_HOUSE', people: 2 });
  const future = new Date(`${today}T00:00:00Z`); future.setUTCDate(future.getUTCDate() + 5); const from = future.toISOString().slice(0, 10); future.setUTCDate(future.getUTCDate() + 2); const to = future.toISOString().slice(0, 10);
  const version = (await read(`/rooms/${r.id}`)).json<{room:{version:number}}>().room.version;
  const closure = await write(`/rooms/${r.id}/closures`, { expectedVersion: version, during: { from, to }, type: 'MAINTENANCE', reason: '合成未来维修' }); expect(closure.statusCode, closure.body).toBe(201);
  const currentVersion = (await read(`/rooms/${r.id}`)).json<{room:{version:number}}>().room.version;
  const blocked = await write(`/rooms/${r.id}/closures`, { expectedVersion: currentVersion, during: { from: today, to: body.placements[0]!.during.to }, type: 'MAINTENANCE', reason: '合成当前维修' });
  expect(blocked.statusCode, blocked.body).toBe(409); expect(blocked.json()).toMatchObject({ code: 'ROOM_CLOSURE_CONFLICT' });
  const payload = { ...draftPayload(1), source: 'WALK_IN', during: body.placements[0]!.during }; const d = await saveInput(payload);
  const rejected = await write('/walk-ins', { draftId: d.id, draftVersion: d.version, placements: [{ ...body.placements[0], clientId: randomUUID(), roomVersion: currentVersion, memberIds: payload.members.map((m) => m.id) }] });
  expect(rejected.statusCode, rejected.body).toBe(409); expect(rejected.json()).toMatchObject({ code: 'ALLOCATION_CONFLICT' }); expect(DraftResponseSchema.parse((await read(`/reservation-drafts/${d.id}`)).json()).draft.reservationId).toBeNull();
});

it('RES-03 IDC-04: clearing one order certificate preserves the person identity and old order, and does not refill an edit draft', async () => {
  const initial = await create(1, true); const another = await create(1, true); const r = initial.reservation;
  const edit = await write(`/reservations/${r.id}/draft`, { draftId: randomUUID(), expectedVersion: r.version }); expect(edit.statusCode, edit.body).toBe(200); const d = DraftResponseSchema.parse(edit.json()).draft;
  const payload = { ...d.payload, members: d.payload.members.map((m) => ({ ...m, document: { action: 'CLEAR' } })) };
  const saved = await write(`/reservation-drafts/${d.id}`, { expectedVersion: d.version, payload }, front, 'PUT'); expect(saved.statusCode, saved.body).toBe(200);
  const changed = await write(`/reservations/${r.id}`, { expectedVersion: r.version, draftId: d.id, draftVersion: DraftResponseSchema.parse(saved.json()).draft.version }, front, 'PUT');
  expect(changed.statusCode, changed.body).toBe(200); const after = ReservationResponseSchema.parse(changed.json()).reservation; expect(after.members[0]!.document).toEqual({ protected: false, type: null, masked: null });
  const repeated = await write(`/reservations/${r.id}/draft`, { draftId: randomUUID(), expectedVersion: after.version }); expect(repeated.statusCode, repeated.body).toBe(200); expect(DraftResponseSchema.parse(repeated.json()).draft.payload.members[0]!.document.protected).toBe(false);
  expect(ReservationResponseSchema.parse((await read(`/reservations/${another.reservation.id}`)).json()).reservation.members[0]!.document.protected).toBe(true);
  expect(await app.runtime.db.selectFrom('person_identity').select('person_id').where('person_id', '=', r.members[0]!.personId).execute()).toHaveLength(1);
});

it('IAM-04 INV-L RES-06: removing the current role denies replay, operation receipt and draft read immediately', async () => {
  const d = await draft(1, true); const key = randomUUID(); const body = { draftId: d.id, draftVersion: d.version };
  expect((await write('/reservations', body, front, 'POST', key)).statusCode).toBe(201);
  await app.runtime.db.deleteFrom('staff_role').where('staff_id', '=', staff.front).where('role', '=', 'FRONT_DESK').execute();
  try {
    expect((await write('/reservations', body, front, 'POST', key)).statusCode).toBe(403);
    expect((await read(`/reservation-operations/${key}`)).statusCode).toBe(403);
    expect((await read(`/reservation-drafts/${d.id}`)).statusCode).toBe(403);
  } finally { await app.runtime.db.insertInto('staff_role').values({ staff_id: staff.front, role: 'FRONT_DESK' }).execute(); }
});
it('IDC-04 INV-K: absent protection keys fail closed without saving raw or unkeyed draft request fingerprints', async () => {
  const noKeys = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false, developmentKey: 'synthetic-reservation-session-key-32-bytes' });
  const id = randomUUID(); const key = randomUUID();
  try {
    const response = await noKeys.app.inject({ method: 'PUT', url: `/api/reservation-drafts/${id}`, payload: { expectedVersion: 0, payload: draftPayload(1, true) }, headers: { cookie: front.cookie, origin, 'x-csrf-token': front.csrf, 'idempotency-key': key } });
    expect(response.statusCode, response.body).toBe(503); expect(response.json()).toMatchObject({ code: 'PERSONAL_DATA_UNAVAILABLE' });
    expect(await app.runtime.db.selectFrom('idempotency').select('key').where('key', '=', key).execute()).toHaveLength(0);
    expect(await app.runtime.db.selectFrom('reservation_draft').select('id').where('id', '=', id).execute()).toHaveLength(0); expect(response.body).not.toContain('E00000001');
  } finally { await noKeys.close(); }
});
