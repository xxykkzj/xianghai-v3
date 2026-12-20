import { startDeviceResultRecoveryWorker } from './device-result-recovery.js';
import { personalDataConfig } from './personal-data.js';
import { bootstrapDevelopment } from '@hms/uat-data';
import { createDevelopmentApplication } from './dev-application.js';
import { startStayRuleWorker } from './stay-rules.js';
import { startApprovalStream } from './approval-stream.js';
import { startApprovalWorker } from './approval-backfills.js';
import { startOutboxWorker } from './outbox.js';
import { requiredEnvironment, safeLog, reportStartupFailure } from './configuration.js';
try {
  const connectionString = requiredEnvironment('DATABASE_URL');
  const markerToken = requiredEnvironment('V2_UAT_MARKER');
  if (process.env['V2_DEV_BOOTSTRAP'] === '1') await bootstrapDevelopment({ connectionString, markerToken });
  const handle = await createDevelopmentApplication({ connectionString, markerToken,
    personalData: personalDataConfig(), origin: process.env['V2_DEV_ORIGIN'] ?? 'http://127.0.0.1:5173', secureCookies: false, scheduledJobs: true,
    developmentKey: requiredEnvironment('V2_DEV_SESSION_KEY'), logSink: safeLog });
  await startOutboxWorker(handle.runtime);
  await startStayRuleWorker(handle.runtime);
  await startDeviceResultRecoveryWorker(handle.runtime);
  await startApprovalWorker(handle.runtime);
  const stream = handle.runtime.approvals?.stream ? startApprovalStream(handle.runtime) : undefined;
  await handle.app.listen({ port: Number(process.env['PORT'] ?? 4300), host: '127.0.0.1' });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void (async () => { try { await stream?.stop(); } finally { await handle.close(); } })(); });
} catch { reportStartupFailure(); }
