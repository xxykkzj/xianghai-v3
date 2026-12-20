import { hashUatPassword } from '../apps/api/src/uat-password-config.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { prepareTestDatabase } from '@hms/db/testing';
import { redactSensitive } from '@hms/domain';
import { seedSyntheticStaff, seedSyntheticInventory } from '@hms/uat-data';
import { MiniLoginResponseSchema, MiniSessionResponseSchema, SessionResponseSchema, WechatInvitationResponseSchema } from '@hms/contracts';
import { createWechatSimulator, createApprovalSimulator, createWorkNotificationSimulator } from '../packages/simulators/src/index.js';
import { createDevelopmentApplication } from '../apps/api/src/dev-application.js';
import { startApprovalWorker } from '../apps/api/src/approval-backfills.js';

import { prepareDingTalkFixtures, e2eApprovalScope } from './fixtures/dingtalk-workflows.js';
import { prepareCardOperationsFixtures } from './fixtures/card-operations.js';

// This runner owns a freshly verified TEST database. It never clears an existing database.
let database: Awaited<ReturnType<typeof prepareTestDatabase>> | undefined;
let application: Awaited<ReturnType<typeof createDevelopmentApplication>> | undefined;
let vite: ChildProcess | undefined;
let stopping = false;
let started = false;
let shutdownRequested = false;

async function stop(exitCode: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  let cleanupFailed = false;
  try {
    if (vite && vite.pid !== undefined && vite.exitCode === null && vite.signalCode === null) {
      const exited = once(vite, 'exit');
      vite.kill('SIGTERM');
      const forceStop = setTimeout(() => vite?.kill('SIGKILL'), 5_000);
      try { await exited; } finally { clearTimeout(forceStop); }
    }
  } catch { cleanupFailed = true; }
  try { await application?.close(); } catch { cleanupFailed = true; }
  try { await database?.close(); } catch { cleanupFailed = true; }
  process.exitCode = cleanupFailed ? 1 : exitCode;
}
function requestShutdown() {
  shutdownRequested = true;
  if (started) void stop(0);
}
process.on('SIGTERM', requestShutdown);
process.on('SIGINT', requestShutdown);

async function start() {
try {
  database = await prepareTestDatabase();
  if (shutdownRequested) { await stop(0); return; }
  await seedSyntheticStaff(database.db);
  await seedSyntheticInventory(database.db);
  const wechatProvider = createWechatSimulator();
  const approvalProvider=createApprovalSimulator(), notificationProvider=createWorkNotificationSimulator();
  application = await createDevelopmentApplication({
    connectionString: database.connectionString,
    origin: 'http://127.0.0.1:5173',
    secureCookies: false,
    accountsEnabled: process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true',
    uatPasswords: { version: 1, accounts: [{ username: 'synthetic-password-admin', staffId: '00000000-0000-4000-8000-000000000001', expiresAt: new Date(Date.now() + 86400_000).toISOString(), ...await hashUatPassword('synthetic-browser-password') }] },
    developmentKey: randomBytes(32).toString('hex'),
    wechat: { appId: wechatProvider.appId, hmacKey: Buffer.alloc(32, 81), provider: wechatProvider },
    approvals: {scopeId:e2eApprovalScope,provider:approvalProvider,activeKeyVersion:'synthetic-v1',encryptionKeys:{'synthetic-v1':Buffer.alloc(32,24)},fingerprintKey:Buffer.alloc(32,25)},
    notifications: {scopeId:'synthetic-e2e-notifications',corpId:'hms-synthetic-corp',agentId:'synthetic-agent',provider:notificationProvider},
    personalData: {
      activeKeyVersion: 'synthetic-v1',
      encryptionKeys: { 'synthetic-v1': Buffer.alloc(32, 21) },
      hmacKey: Buffer.alloc(32, 22),
      draftEncryptionKeys: { 'synthetic-v1': Buffer.alloc(32, 23) },
    },
  });
  if (shutdownRequested) { await stop(0); return; }
  if (process.env['V2_TEST_FORMAL_ACCOUNTS'] === 'true') {
    const formalId = '00000000-0000-4000-8000-000000000021';
    await application.runtime.db.insertInto('staff').values({ id: formalId, name: '合成账号管理员师兄' }).execute();
    await application.runtime.db.insertInto('staff_role').values({ staff_id: formalId, role: 'ADMIN' }).execute();
    const credential = await hashUatPassword('Synthetic-browser-formal-021');
    await application.runtime.db.insertInto('employee_account').values({ staff_id: formalId, username: 'synthetic-formal-admin', password_salt: credential.salt, password_hash: credential.hash,
      must_change_password: false, display_key: '合成账号管理员', profile_completed: true }).execute();
  }
  if (process.env['V2_TEST_FORMAL_ACCOUNTS'] !== 'true') {
    await prepareSyntheticBindings(application, wechatProvider);
    await prepareCardOperationsFixtures(application);
    await prepareDingTalkFixtures(application, approvalProvider, notificationProvider);
    await startApprovalWorker(application.runtime);
    await settleInitialApprovalJobs(application);
    if (shutdownRequested) { await stop(0); return; }
  }
  await application.app.listen({ host: '127.0.0.1', port: 4310 });
  const webDirectory = fileURLToPath(new URL('../apps/web/', import.meta.url));
  const viteEntry = fileURLToPath(new URL('../apps/web/node_modules/vite/bin/vite.js', import.meta.url));
  vite = spawn(process.execPath, [viteEntry, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
    cwd: webDirectory,
    env: { ...process.env, V2_DEV_API_URL: 'http://127.0.0.1:4310' },
    stdio: 'inherit',
  });
  vite.once('exit', (code) => { if (!stopping) void stop(code ?? 1); });
  vite.once('error', () => { void stop(1); });
  started = true;
  if (shutdownRequested) await stop(0);
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  console.error('M0_E2E_STARTUP_FAILED', redactSensitive(message));
  await stop(1);
}

}
// The fixture's direct processing leaves real FETCH/RECOMMEND jobs. Let the production
// consumer complete them before any browser can open a correction draft. This reads live
// queue rows (not cached statistics) and never deletes, cancels or manually completes jobs.
async function settleInitialApprovalJobs(app: Awaited<ReturnType<typeof createDevelopmentApplication>>) {
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    if (shutdownRequested) return;
    const jobs = await app.runtime.boss.findJobs(app.runtime.approvalQueue);
    if (jobs.length === 0) throw new Error('E2E_APPROVAL_FIXTURE_JOBS_MISSING');
    if (jobs.some(job => job.state === 'failed' || job.state === 'cancelled')) throw new Error('E2E_APPROVAL_FIXTURE_JOB_FAILED');
    if (jobs.every(job => job.state === 'completed')) return;
    await delay(100);
  }
  throw new Error('E2E_APPROVAL_FIXTURE_JOBS_NOT_SETTLED');
}
// Test-only real API setup: independent bindings for the two sequential browser projects.
async function prepareSyntheticBindings(app: Awaited<ReturnType<typeof createDevelopmentApplication>>, provider: ReturnType<typeof createWechatSimulator>) {
  const origin = 'http://127.0.0.1:5173';
  const logged = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: '00000000-0000-4000-8000-000000000001' } });
  if (logged.statusCode !== 201) throw new Error('E2E_SYNTHETIC_ADMIN_LOGIN_FAILED');
  const cookie = logged.cookies.map(item => `${item.name}=${item.value}`).join('; ');
  const csrf = SessionResponseSchema.parse(logged.json()).csrfToken;
  for (const suffix of ['2', '3']) {
    const staffId = `00000000-0000-4000-8000-00000000000${suffix}`;
    const invitation = await app.app.inject({ method: 'POST', url: '/api/wechat/invitations', headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() }, payload: { staffId } });
    if (invitation.statusCode !== 201) throw new Error('E2E_SYNTHETIC_INVITATION_FAILED');
    const issued = WechatInvitationResponseSchema.parse(invitation.json());
    const login = await app.app.inject({ method: 'POST', url: '/api/mini/auth/login', headers: { 'idempotency-key': randomUUID() }, payload: { code: provider.issueCode(`synthetic-web-fixture-${suffix}`) } });
    if (login.statusCode !== 201) throw new Error('E2E_SYNTHETIC_MINI_LOGIN_FAILED');
    const credential = MiniLoginResponseSchema.parse(login.json());
    if (credential.state !== 'UNBOUND') throw new Error('E2E_SYNTHETIC_MINI_EXPECTED_UNBOUND');
    const headers = { authorization: `Bearer ${credential.token}`, 'idempotency-key': randomUUID() };
    const bound = await app.app.inject({ method: 'POST', url: '/api/mini/binding', headers, payload: { invitationCode: issued.code } });
    if (bound.statusCode !== 200) throw new Error('E2E_SYNTHETIC_BINDING_FAILED');
    const session = await app.app.inject({ url: '/api/mini/session', headers });
    if (session.statusCode !== 200 || MiniSessionResponseSchema.parse(session.json()).session.staff.id !== staffId) throw new Error('E2E_SYNTHETIC_BOUND_SESSION_FAILED');
  }
}
await start();
