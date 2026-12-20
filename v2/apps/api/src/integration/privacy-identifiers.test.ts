import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createDevelopmentApplication } from '../dev-application.js';

const origin = 'http://127.0.0.1:5173', adminId = '00000000-0000-4000-8000-000000000001';
const reservationId = 'a0fdf2fd-1067-48fc-bf72-b19663169562', draftId = 'a1fdf2fd-1067-48fc-bf72-b19663169562';
const reference = `XH-${reservationId}`;
const logs: Record<string, unknown>[] = [];
let app: Awaited<ReturnType<typeof createDevelopmentApplication>>, cookie = '', csrf = '';
beforeAll(async () => {
  app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin, secureCookies: false,
    developmentKey: 'synthetic-privacy-identifiers-session-key', logSink: entry => { logs.push(entry); },
    personalData: integrationPersonalDataConfig() });
  const logged = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: adminId } });
  expect(logged.statusCode).toBe(201); cookie = logged.cookies.map(c => `${c.name}=${c.value}`).join('; '); csrf = logged.json<{ csrfToken: string }>().csrfToken;
});
afterAll(async () => { await app?.close(); });

it('OPS-01: real edit-draft HTTP persists and reads the exact phone-shaped reservation UUID in its audit', async () => {
  await app.runtime.db.insertInto('reservation').values({ id: reservationId, reference, source: 'FRONT_DESK', mode: 'PERSON', during: '[2099-08-01,2099-08-03)', created_by: adminId }).execute();
  const result = await app.app.inject({ method: 'POST', url: `/api/reservations/${reservationId}/draft`,
    headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() }, payload: { draftId, expectedVersion: 1 } });
  expect(result.statusCode).toBe(200);
  const stored = await app.runtime.db.selectFrom('audit_event').selectAll().where('action', '=', 'reservation.draft.created').where('entity_id', '=', draftId).executeTakeFirstOrThrow();
  expect(stored.before_after).toEqual({ reservationId, reservationVersion: 1 });
  const audit = await app.app.inject({ url: `/api/audit/reservation_draft/${draftId}`, headers: { cookie } });
  expect(audit.statusCode).toBe(200);
  expect(audit.json<{ events: object[] }>().events).toEqual([expect.objectContaining({ id: stored.id, entity_id: draftId,
    request_id: result.headers['x-request-id'], before_after: { reservationId, reservationVersion: 1 } })]);
});

it('OPS-01: real audit pages preserve exact record, actor, entity and request IDs while omitting free text and private fields', async () => {
  const target = 'a2fdf2fd-1067-48fc-bf72-b19663169562', actorId = 'a3fdf2fd-1067-48fc-bf72-b19663169562';
  await app.runtime.db.insertInto('staff').values({ id: actorId, name: '合成编号审计员工', status: 'ACTIVE' }).execute();
  const ids = Array.from({ length: 101 }, (_, n) => `${(0xb0000000 + n).toString(16)}-1067-48fc-bf72-b19663169562`);
  await app.runtime.db.insertInto('audit_event').values(ids.map(id => ({ id, actor_id: actorId, action: 'synthetic.identifier.pagination', entity_type: 'reservation', entity_id: target,
    request_id: target, recorded_at: '2026-10-03T00:00:00.123456Z', before_after: { reservationId, reference, affectedStayIds: [target],
      remarks: '合成电话 19663169562', identityNumber: target, phone: '19663169562' } }))).execute();
  type Page = { events: { id: string; actor_id: string; entity_id: string; request_id: string; before_after: object }[]; nextCursor: string | null };
  const read = (suffix = '') => app.app.inject({ url: `/api/audit/reservation/${target}${suffix}`, headers: { cookie } });
  const firstResponse = await read(); expect(firstResponse.statusCode).toBe(200); const first = firstResponse.json<Page>();
  expect(first.events).toHaveLength(100); expect(first.nextCursor).toBe(ids[99]);
  const secondResponse = await read(`?after=${first.nextCursor}`); expect(secondResponse.statusCode).toBe(200); const second = secondResponse.json<Page>();
  expect(second.events).toHaveLength(1); expect(second.nextCursor).toBeNull();
  const all = [...first.events, ...second.events]; expect(all.map(row => row.id)).toEqual(ids);
  for (const row of all) {
    expect(row).toMatchObject({ actor_id: actorId, entity_id: target, request_id: target });
    expect(row.before_after).toEqual({ reservationId, reference, affectedStayIds: [target], privateDetailsOmitted: true });
    expect(row.before_after).not.toHaveProperty('remarks');
    expect(row.before_after).not.toHaveProperty('identityNumber');
    expect(row.before_after).not.toHaveProperty('phone');
    expect(JSON.stringify(row.before_after)).not.toContain('合成电话');
    expect(JSON.stringify(row.before_after)).not.toContain('196****9562');
  }
});

it('OPS-04: the real runtime log boundary preserves correlation UUIDs while hiding private strings and arbitrary ID suffix fields', () => {
  app.runtime.log({ level: 'error', code: 'SYNTHETIC_IDENTIFIER_PROBE', requestId: reservationId, reservationId,
    failureId: draftId, businessReference: reference, detail: `合成自由文本 ${reference}`, phone: '19663169562', identityNumber: reservationId,
    customId: reservationId, token: 'synthetic-sensitive-log-token' });
  expect(logs.at(-1)).toEqual({ level: 'error', code: 'SYNTHETIC_IDENTIFIER_PROBE', requestId: reservationId, reservationId, failureId: draftId,
    businessReference: reference, detail: '合成自由文本 XH-a0fdf2fd-1067-48fc-bf72-b196****9562', phone: '196****9562',
    identityNumber: '[已隐藏]', customId: 'a0fdf2fd-1067-48fc-bf72-b196****9562', token: '[已隐藏]' });
});
