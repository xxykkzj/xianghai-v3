import type { Generated } from 'kysely';
import type { DefaultTimestamp, Timestamp } from './types.js';
export interface EmployeeAccountTable {
  staff_id: string; username: string; password_salt: string; password_hash: string;
  must_change_password: Generated<boolean>; display_key: Generated<string | null>;
  profile_completed: Generated<boolean>; version: Generated<number>; created_at: DefaultTimestamp;
}
export interface AccountRateTable { bucket: string; window_start: Timestamp; attempts: number }
