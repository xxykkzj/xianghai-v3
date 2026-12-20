import { configuredServices } from './configured-services.js';
import { deploymentDatabaseConfiguration } from './deployment-config.js';
import { startDeviceResultRecoveryWorker } from './device-result-recovery.js';
import { fileURLToPath } from 'node:url';
import { createRuntime } from './runtime.js';
import { startStayRuleWorker } from './stay-rules.js';
import { startApprovalStream } from './approval-stream.js';
import { startApprovalWorker } from './approval-backfills.js';
import { startOutboxWorker } from './outbox.js';
import { requiredEnvironment, safeLog, reportStartupFailure } from './configuration.js';
try {
  const runtime = await createRuntime({ connectionString: requiredEnvironment('DATABASE_URL'), origin: requiredEnvironment('V2_ORIGIN'), secureCookies: true, scheduledJobs: true, migrationsDir: fileURLToPath(new URL('./migrations/', import.meta.url)),
    ...deploymentDatabaseConfiguration(), ...configuredServices(), logSink: safeLog });
  // External notification credentials/adapters are configured by the deployment boundary.
  await startOutboxWorker(runtime);
  await startStayRuleWorker(runtime);
  await startDeviceResultRecoveryWorker(runtime);
  await startApprovalWorker(runtime);
  const stream = runtime.approvals?.stream ? startApprovalStream(runtime) : undefined;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void (async () => { try { await stream?.stop(); } finally { await runtime.close(); } })(); });
} catch { reportStartupFailure(); }
