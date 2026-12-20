import { sql, type Transaction } from 'kysely';
import type { Database } from '@hms/db';

export interface DeviceResultApplyOptions { lockTimeoutMs?: number; statementTimeoutMs?: number }
export async function configureDeviceResultTransaction(db: Transaction<Database>, options: DeviceResultApplyOptions = {}): Promise<void> {
  for (const value of [options.lockTimeoutMs, options.statementTimeoutMs]) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 120000)) throw new Error('INVALID_DEVICE_RESULT_TIMEOUT');
  }
  // true makes these SET LOCAL values: transaction commit/rollback restores the
  // pooled connection. PostgreSQL cancels the query; no abandoned JS promise writes on.
  if (options.lockTimeoutMs !== undefined) await sql`select set_config('lock_timeout', ${`${options.lockTimeoutMs}ms`}, true)`.execute(db);
  if (options.statementTimeoutMs !== undefined) await sql`select set_config('statement_timeout', ${`${options.statementTimeoutMs}ms`}, true)`.execute(db);
}
