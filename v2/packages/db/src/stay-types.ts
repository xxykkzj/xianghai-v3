import type { Generated } from 'kysely';
import type { DefaultTimestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';

export type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
export interface TaskTable {
  id: string; room_id: string; type: 'CLEANING' | 'MAINTENANCE' | 'INSPECTION'; status: Generated<TaskStatus>; version: Generated<number>;
  created_by: Generated<string | null>; created_at: DefaultTimestamp;
  completed_by: Generated<string | null>; completed_at: OptionalTimestamp;
  description: Generated<string>; assignee_id: Generated<string | null>; updated_at: DefaultTimestamp;
  closure_id: Generated<string | null>; blocking_from: OptionalTimestamp; blocking_released_at: OptionalTimestamp;
}
export interface TaskSourceTable {
  id: string; task_id: string; stay_event_id: string; room_stay_id: string; occupant_id: Generated<string | null>;
  occurred_at: DefaultTimestamp;
}
export interface StaySettingsTable {
  singleton: Generated<boolean>; version: Generated<number>;
  card_expiry_local_time: Generated<string | null>; updated_by: Generated<string | null>; updated_at: DefaultTimestamp;
}
