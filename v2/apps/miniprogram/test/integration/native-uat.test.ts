import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { SessionResponseSchema, WechatInvitationResponseSchema } from '@hms/contracts';
import { createMiniUatServer } from '../../../../tools/mini-uat/server.js';
import { MiniClient, type NativePlatform } from '../../src/core/runtime.js';
import { NativeAuth } from '../../src/core/auth.js';
import { createUatPlatform } from '../../src/uat/platform.js';
import { isUatOrigin } from '../../src/uat/config.js';
let server: Awaited<ReturnType<typeof createMiniUatServer>>;
const accessKey = randomBytes(32).toString('hex');
beforeAll(async () => { server = await createMiniUatServer({ connectionString: inject('databaseUrl'), databasePurpose: 'TEST', markerToken: 'synthetic-unused-native-uat-marker', mode: 'synthetic-mini-uat', host: '127.0.0.1', port: 0, uatKey: accessKey, developmentKey: randomBytes(32).toString('hex'), wechatHmacKey: randomBytes(32).toString('hex') }); });
afterAll(async () => { await server?.close(); });
it('IAM-03 C3 native UAT platform issues a real local code, binds normally and retains only installation UUID across logout/login', async () => {
  const origin = 'http://127.0.0.1:5175';
  const logged = await fetch(server.baseUrl + '/api/dev/login', { method: 'POST', headers: { origin, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify({ staffId: '00000000-0000-4000-8000-000000000001' }) });
  expect(logged.status).toBe(201);
  const cookie = logged.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), csrf = SessionResponseSchema.parse(await logged.json()).csrfToken;
  const staffId = randomUUID();
  await server.application.runtime.db.transaction().execute(async db => { await db.insertInto('staff').values({ id: staffId, name: '合成原生 UAT 员工' }).execute(); await db.insertInto('staff_role').values({ staff_id: staffId, role: 'HOUSEKEEPING' }).execute(); });
  const issued = await fetch(server.baseUrl + '/api/wechat/invitations', { method: 'POST', headers: { origin, cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify({ staffId }) });
  expect(issued.status).toBe(201); const invitation = WechatInvitationResponseSchema.parse(await issued.json());
  const values = new Map<string, string>(); let realWxLogins = 0; let codeRequests = 0;
  const platform: NativePlatform = {
    login: async () => { realWxLogins++; throw new Error('Actual WeChat login forbidden in synthetic UAT'); }, randomBytes: async () => randomBytes(16), confirm: async () => true,
    storage: { get: key => values.get(key) ?? null, set: (key, value) => { values.set(key, value); }, remove: key => { values.delete(key); } },
    http: input => { if (input.url.endsWith('/api/mini-uat/code')) codeRequests++; const abort = new AbortController(); return { promise: fetch(input.url, { method: input.method, headers: input.headers, signal: abort.signal, ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }) }).then(async response => ({ statusCode: response.status, data: await response.json() as unknown })), cancel: () => abort.abort() }; },
  };
  const api = new MiniClient(createUatPlatform(platform, { baseUrl: server.baseUrl, uatKey: accessKey }), server.baseUrl, isUatOrigin);
  const auth = new NativeAuth(api, () => {});
  await auth.login(); expect(auth.failure?.code ?? null).toBeNull(); expect(auth.state).toBe('UNBOUND');
  await auth.bind(invitation.code!); expect(auth.failure?.code ?? null).toBeNull(); expect(auth.session?.staff.id).toBe(staffId);
  const originalId = values.get('hms:mini-uat:installation'); expect(originalId).toMatch(/^[a-f\d-]{36}$/); expect(values.size).toBe(1);
  await auth.logout(); expect(auth.failure).toBeNull(); expect(auth.state).toBe('SIGNED_OUT');
  await auth.login(); expect(auth.failure?.code ?? null).toBeNull(); expect(auth.state).toBe('BOUND'); expect(auth.session?.staff.id).toBe(staffId);
  expect(codeRequests).toBe(2); expect(realWxLogins).toBe(0); expect([...values.values()]).toEqual([originalId]);
  expect(JSON.stringify([...values])).not.toContain(accessKey); expect(JSON.stringify([...values])).not.toContain(invitation.code);
  expect(await server.application.runtime.db.selectFrom('wechat_binding').select('id').where('staff_id', '=', staffId).execute()).toHaveLength(1);
});
