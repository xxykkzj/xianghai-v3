import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { DingTalkChallengeResponseSchema } from '@hms/contracts';
import { createDingTalkIdentitySimulator } from '@hms/simulators';
import { createApplication } from '../application.js';
import { AnonymousAuditGate } from '../anonymous-audit.js';

const origin = 'http://127.0.0.1:5173';
const simulator = createDingTalkIdentitySimulator();
let handle: Awaited<ReturnType<typeof createApplication>>;

beforeAll(async () => {
  handle = await createApplication({
    connectionString: inject('databaseUrl'), origin, secureCookies: false,
    dingtalk: {
      scopeId: `synthetic-audit-review-${randomUUID()}`, corpId: 'synthetic-audit-review',
      clientId: 'synthetic-audit-review', environment: 'SYNTHETIC',
      fingerprintKey: Buffer.alloc(32, 47), provider: simulator.provider,
    },
  });
  handle.runtime.anonymousAudit = new AnonymousAuditGate({ now: () => 0 });
});
afterAll(async () => { await handle?.close(); });

it('M0-N2 IAM-04: anonymous invalid-code denials share one bounded audit budget while all failed attempts remain durable', async () => {
  const requestIds: string[] = [], attemptIds: string[] = [], challengeRequestIds: string[] = [];
  for (let index = 0; index < 30; index++) {
    const challenge = await handle.app.inject({
      method: 'POST', url: '/api/auth/dingtalk/challenges',
      headers: { origin, 'idempotency-key': randomUUID() }, payload: { flow: 'H5_SILENT' },
    });
    expect(challenge.statusCode).toBe(201);
    challengeRequestIds.push(challenge.headers['x-request-id'] as string);
    const value = DingTalkChallengeResponseSchema.parse(challenge.json()).challenge;
    const key = randomUUID();
    attemptIds.push(key);
    const denied = await handle.app.inject({
      method: 'POST', url: '/api/auth/dingtalk/exchange',
      headers: { origin, 'idempotency-key': key, cookie: challenge.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ') },
      payload: { challengeId: value.id, state: value.state, code: `synthetic-unissued-${randomUUID()}` },
    });
    expect(denied.statusCode).toBe(401);
    expect(denied.cookies).toHaveLength(0);
    requestIds.push(denied.headers['x-request-id'] as string);
  }

  expect(simulator.calls()).toBe(30);
  const attempts = await handle.runtime.db.selectFrom('dingtalk_login_attempt').select(['state', 'session_id', 'staff_id'])
    .where('id', 'in', attemptIds).execute();
  expect(attempts).toHaveLength(30);
  expect(attempts.every(attempt => attempt.state === 'FAILED' && attempt.session_id === null && attempt.staff_id === null)).toBe(true);
  expect(await handle.runtime.db.selectFrom('audit_event').select('id').where('request_id', 'in', challengeRequestIds)
    .where('action', '=', 'session.challenge.created').execute()).toHaveLength(30);
  const denials = await handle.runtime.db.selectFrom('audit_event').select(['action', 'actor_id']).where('request_id', 'in', requestIds)
    .where('action', 'in', ['access.denied', 'session.login.failed']).execute();
  expect(denials.every(event => event.actor_id === null)).toBe(true);
  expect(denials.length).toBeGreaterThan(0);
  expect(denials.length).toBeLessThanOrEqual(20);
});
