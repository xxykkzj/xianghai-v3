import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Database } from '@hms/db';

export interface DeviceCommandExpiryOptions {
  deviceId?: string;
  commandIds?: readonly string[];
  now?: Date;
  limit?: number;
  skipLocked?: boolean;
}
export async function expireDeviceCommandClaims(db: Transaction<Database>, options: DeviceCommandExpiryOptions = {}): Promise<number> {
  const limit = options.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('INVALID_EXPIRY_BATCH_SIZE');
  let query = db.selectFrom('device_command').select('id').where('state', '=', 'CLAIMED')
    .where('unknown_after', '<=', options.now ?? sql<Date>`clock_timestamp()`);
  if (options.deviceId) query = query.where('target_device_id', '=', options.deviceId);
  if (options.commandIds) query = query.where('id', 'in', [...options.commandIds]);
  query = query.orderBy('id').limit(limit).forUpdate();
  if (options.skipLocked) query = query.skipLocked();
  const candidates = await query.execute();
  if (!candidates.length) return 0;
  const changed = await db.updateTable('device_command').set({ state: 'UNKNOWN', business_state: 'REQUIRES_RECONCILIATION', business_error: 'COMMAND_RESULT_UNKNOWN' })
    .where('id', 'in', candidates.map(row => row.id)).where('state', '=', 'CLAIMED').returning('id').execute();
  if (changed.length) await db.insertInto('audit_event').values(changed.map(row => ({ actor_id: null, action: 'device.command.timeout', entity_type: 'device_command', entity_id: row.id,
    before_after: { fromState: 'CLAIMED', state: 'UNKNOWN' }, request_id: randomUUID() }))).execute();
  return changed.length;
}
