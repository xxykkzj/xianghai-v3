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
  singleton: Generated<boolean>; version: Generated<number>; no_show_enabled: Generated<boolean>;
  no_show_local_time: Generated<string>; overdue_auto_checkout_enabled: Generated<boolean>;
  card_expiry_local_time: Generated<string | null>; updated_by: Generated<string | null>; updated_at: DefaultTimestamp;
}
export interface StayRuleExecutionTable {
  id: string; rule: 'NO_SHOW' | 'OVERDUE'; subject_kind: 'STAY' | 'OCCUPANT'; subject_id: string;
  business_date: string; settings_version: number; outcome: 'APPLIED' | 'NOTIFIED' | 'BLOCKED';
  event_id: Generated<string | null>; created_at: DefaultTimestamp;
}

/** Operational failure projection; execution outcomes remain append-only in stay_rule_execution. */
export interface StayRuleFailureTable {
  id: string; reservation_id: string; rule: 'NO_SHOW' | 'OVERDUE' | 'EVALUATION';
  subject_kind: 'RESERVATION' | 'STAY' | 'OCCUPANT'; subject_id: string;
  business_date: string; settings_version: Generated<number | null>; error_code: string;
  first_seen_at: DefaultTimestamp; last_seen_at: DefaultTimestamp; attempts: Generated<number>;
  resolved_at: OptionalTimestamp; notification_queued_at: OptionalTimestamp; notification_attempts: Generated<number>;
}
