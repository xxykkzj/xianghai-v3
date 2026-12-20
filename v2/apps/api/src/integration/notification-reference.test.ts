import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { NotificationResponseSchema, NotificationsResponseSchema, type NotificationTopic } from '@hms/contracts';
import { createWorkNotificationSimulator } from '@hms/simulators';
import { createDevelopmentApplication } from '../dev-application.js';
import { deliverOutbox } from '../outbox.js';
import { fixture } from './stay-test-fixtures.js';
const reservationId = '20fdf2fd-1067-48fc-bf72-b19663169562';
const taskId = '31fdf2fd-1067-48fc-bf72-b19663169562';
const approvalId = '41fdf2fd-1067-48fc-bf72-b19663169562';
const reference = `XH-${reservationId}`;
const provider = createWorkNotificationSimulator();
let application: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let cookie = '';
const corpId = `synthetic-reference-${randomUUID()}`, recipient = randomUUID();
beforeAll(async () => {
  application = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin: 'http://127.0.0.1:5173', secureCookies: false, developmentKey: 'synthetic-notification-reference-session-key', outboxQueue: `reference-${randomUUID()}`, notifications: { scopeId: 'synthetic-reference', corpId, agentId: 'synthetic-reference-agent', provider } });
  const response = await application.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin: 'http://127.0.0.1:5173', 'idempotency-key': randomUUID() }, payload: { staffId: '00000000-0000-4000-8000-000000000001' } });
  expect(response.statusCode).toBe(201); cookie = response.cookies.map(value => `${value.name}=${value.value}`).join('; ');
  await application.runtime.db.insertInto('staff').values({ id: recipient, name: '合成编号通知接收者' }).execute();
  await application.runtime.db.insertInto('staff_role').values({ staff_id: recipient, role: 'FRONT_DESK' }).execute();
  await application.runtime.db.insertInto('dingtalk_identity').values({ id: randomUUID(), corp_id: corpId, user_id: 'synthetic-reference-recipient', staff_id: recipient }).execute();
  await application.runtime.db.insertInto('notification_settings').values({ singleton: true, recipient_staff_ids: [recipient] }).onConflict(value => value.column('singleton').doUpdateSet({ recipient_staff_ids: [recipient] })).execute();
  await application.runtime.db.insertInto('reservation').values({ id: reservationId, reference, source: 'FRONT_DESK', mode: 'PERSON', during: '[2099-06-01,2099-06-04)', created_by: '00000000-0000-4000-8000-000000000001' }).execute();
  const room = await fixture();
  await application.runtime.db.insertInto('task').values({ id: taskId, room_id: room.room, type: 'MAINTENANCE', description: '合成维修通知' }).execute();
});
afterAll(async () => { if (application) { await application.runtime.db.deleteFrom('notification_settings').execute(); await application.close(); } });
const cases: { topic: NotificationTopic; eventTopic: string; kind: 'RESERVATION' | 'TASK' | 'APPROVAL' | 'PAYLOAD' }[] = [
  { topic: 'CHECK_IN', eventTopic: 'reservation.stays.checked_in', kind: 'RESERVATION' },
  { topic: 'CLEANING', eventTopic: 'reservation.stays.checked_out', kind: 'RESERVATION' },
  { topic: 'MAINTENANCE', eventTopic: 'task.create', kind: 'TASK' },
  { topic: 'APPROVAL_ATTENTION', eventTopic: 'approval.attention', kind: 'APPROVAL' },
  { topic: 'NO_SHOW', eventTopic: 'stay.rule.no_show', kind: 'RESERVATION' },
  { topic: 'OVERDUE', eventTopic: 'stay.rule.overdue', kind: 'RESERVATION' },
  { topic: 'RULE_FAILURE', eventTopic: 'stay.rule.failed', kind: 'PAYLOAD' },
];
for (const { topic, eventTopic, kind } of cases) {
it(`NTF-01 NTF-03 M7-R1 ${topic}: fixed UUID survives database facts, provider delivery and real HTTP list/detail`, async () => {
  const id = randomUUID();
  const payload = kind === 'RESERVATION' ? { entityType: 'reservation', entityId: reservationId }
    : kind === 'TASK' ? { taskId } : kind === 'APPROVAL' ? { approvalId, instanceReference: reference }
    : { reservationReference: reference, ruleName: '逾期处理' };
  await application.runtime.db.insertInto('outbox').values({ id, topic: eventTopic, payload, last_error: null, completed_at: null }).execute();
  const before = provider.submissions().length;
  await deliverOutbox(application.runtime, id);
  const afterSend = await application.runtime.db.selectFrom('outbox').select(['state', 'last_error']).where('id', '=', id).executeTakeFirstOrThrow();
  expect(afterSend).toEqual({ state: 'PENDING', last_error: null });
  const sent = provider.submissions().at(-1)!; expect(provider.submissions()).toHaveLength(before + 1);
  const link = kind === 'RESERVATION' ? `/reservations/${reservationId}` : kind === 'TASK' ? `/tasks/${taskId}` : kind === 'APPROVAL' ? `/approvals/${approvalId}` : `/notifications/${id}`;
  expect(sent.text).toContain(link);
  if (!['CLEANING', 'MAINTENANCE'].includes(topic)) expect(sent.text).toContain(reference);
  await deliverOutbox(application.runtime, id); await deliverOutbox(application.runtime, id);
  expect(provider.submissions()).toHaveLength(before + 1);
  const detail = await application.app.inject({ url: `/api/notifications/${id}`, headers: { cookie } });
  expect(detail.statusCode, detail.body).toBe(200);
  expect(NotificationResponseSchema.parse(detail.json()).notification).toMatchObject({ state: 'SENT', topic, businessReference: kind === 'TASK' ? null : reference });
  const list = await application.app.inject({ url: '/api/notifications', headers: { cookie } });
  expect(list.statusCode, list.body).toBe(200); NotificationsResponseSchema.parse(list.json());
});
}
