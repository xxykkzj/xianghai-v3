import { createDatabase } from '@hms/db';
import { configuredServices } from './configured-services.js';
import { deploymentDatabaseConfiguration } from './deployment-config.js';
import { startDeviceResultRecoveryWorker } from './device-result-recovery.js';
import { fileURLToPath } from 'node:url';
import { createRuntime } from './runtime.js';
import { missingStreamReport, readStreamStatus, startApprovalStream } from './approval-stream.js';
import { startApprovalWorker } from './approval-backfills.js';
import { startOutboxWorker } from './outbox.js';
import { requiredEnvironment, safeLog, reportStartupFailure } from './configuration.js';
async function printStreamStatus() {
  const approvals = configuredServices().approvals;
  if (!approvals?.stream) {
    console.log('钉钉 Stream 未配置');
    return;
  }
  const database = createDatabase(requiredEnvironment('DATABASE_URL'));
  try {
    // 重建后只接受新容器的上报，不能沿用上次成功的心跳。
    const since = new Date(requiredEnvironment('O1_WORKER_STARTED'));
    for (let attempt = 0; ; attempt++) {
      const status = await readStreamStatus(database.db, approvals.scopeId, since);
      if (status.state === 'CONNECTED') {
        console.log('钉钉 Stream 已连接');
        return;
      }
      if (attempt >= 25 || status.reason !== missingStreamReport) {
        console.log('钉钉 Stream 连接失败，' + status.reason);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } finally { await database.destroy(); }
}

async function runWorker() {
  const runtime = await createRuntime({ connectionString: requiredEnvironment('DATABASE_URL'), origin: requiredEnvironment('V2_ORIGIN'), secureCookies: true, scheduledJobs: true, migrationsDir: fileURLToPath(new URL('./migrations/', import.meta.url)),
    ...deploymentDatabaseConfiguration(), ...configuredServices(), logSink: safeLog });
  // External notification credentials/adapters are configured by the deployment boundary.
  await startOutboxWorker(runtime);
  await startDeviceResultRecoveryWorker(runtime);
  await startApprovalWorker(runtime);
  const stream = runtime.approvals?.stream ? startApprovalStream(runtime) : undefined;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void (async () => { try { await stream?.stop(); } finally { await runtime.close(); } })(); });
}
try {
  if (process.argv[2] === '--stream-status') await printStreamStatus();
  else await runWorker();
} catch { reportStartupFailure(); }
