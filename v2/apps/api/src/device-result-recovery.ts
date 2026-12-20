import type { Kysely } from 'kysely';
import { expireDeviceCommandClaims } from './device-command-expiry.js';
import type { DeviceResultApplyOptions } from './device-result-transaction.js';
import type { Database } from '@hms/db';
import { applyDeviceCommandResult } from './device-command-business.js';
import type { Runtime } from './runtime.js';

/** Recovers local business bookkeeping only; adapters are not called. onlyCommandIds scopes tests. */
export async function runDeviceResultRecovery(db: Kysely<Database>, log: Runtime['log'], options: { afterId?: string; batchSize?: number; onlyCommandIds?: readonly string[]; applyTimeouts?: DeviceResultApplyOptions } = {}) {
  const { afterId, batchSize = 100, onlyCommandIds, applyTimeouts = { lockTimeoutMs: 1000, statementTimeoutMs: 10000 } } = options;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error('INVALID_RECOVERY_BATCH_SIZE');
  const expired = await db.transaction().execute(tx => expireDeviceCommandClaims(tx, { ...(onlyCommandIds ? { commandIds: onlyCommandIds } : {}), limit: 100, skipLocked: true }));
  let query = db.selectFrom('device_command as c').innerJoin('device_command_result as r', 'r.command_id', 'c.id').select('c.id').where('c.business_applied_at', 'is', null);
  if (onlyCommandIds) query = query.where('c.id', 'in', [...onlyCommandIds]);
  if (afterId) query = query.where('c.id', '>', afterId);
  const rows = await query.orderBy('c.id').limit(batchSize).execute();
  const summary = { expired, scanned: rows.length, completed: 0, failed: 0, afterId: rows.length === batchSize ? rows.at(-1)!.id : null };
  for (const row of rows) {
    try { await applyDeviceCommandResult(db, row.id, applyTimeouts); summary.completed++; }
    catch { summary.failed++; log({ level: 'error', code: 'DEVICE_BUSINESS_RECOVERY_FAILED', commandId: row.id }); }
  }
  return summary;
}
export async function startDeviceResultRecoveryWorker(runtime: Runtime) {
  const queue = `${runtime.outboxQueue}.device-results`;
  await runtime.boss.createQueue(queue, { retryLimit: 5, retryDelay: 10, retryBackoff: true, expireInSeconds: 120 });
  await runtime.boss.work<{ afterId?: string }>(queue, { transactional: false, pollingIntervalSeconds: 1 }, async jobs => {
    for (const job of jobs) {
      const summary = await runDeviceResultRecovery(runtime.db, runtime.log, job.data);
      // Keyset continuation ensures one broken result cannot starve later pages. The next minute retries failures.
      if (summary.afterId) await runtime.boss.send(queue, { afterId: summary.afterId });
    }
  });
  await runtime.boss.schedule(queue, '* * * * *', {}, { tz: 'Asia/Shanghai' });
  await runtime.boss.send(queue, {});
}
