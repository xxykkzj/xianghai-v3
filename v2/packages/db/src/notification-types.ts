import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export type NotificationTopic='CHECK_IN'|'CLEANING'|'MAINTENANCE'|'APPROVAL_ATTENTION'|'NO_SHOW'|'OVERDUE'|'RULE_FAILURE';
export type NotificationPhase='UNPREPARED'|'READY'|'SUBMITTING'|'AWAITING_RESULT'|'COMPLETE';
export interface NotificationSettingsTable {singleton:Generated<boolean>;version:Generated<number>;recipient_staff_ids:Generated<string[]>;updated_by:Generated<string|null>;updated_at:DefaultTimestamp}
export interface NotificationTemplateTable {topic:NotificationTopic;version:Generated<number>;enabled:Generated<boolean>;text:string;updated_by:Generated<string|null>;updated_at:DefaultTimestamp}
export interface NotificationDeliveryTable {
 outbox_id:string;topic:NotificationTopic|null;phase:Generated<NotificationPhase>;scope_id:Generated<string|null>;agent_id:Generated<string|null>;
 business_reference:Generated<string|null>;template_version:Generated<number|null>;rendered_text:Generated<string|null>;recipient_staff_ids:Generated<string[]>;
 task_id:Generated<string|null>;frozen_at:OptionalTimestamp;created_at:DefaultTimestamp;updated_at:DefaultTimestamp;
}
export type NotificationRecipientOutcome='UNSENT'|'ACCEPTED'|'SUCCEEDED'|'FAILED'|'INVALID'|'FORBIDDEN'|'UNKNOWN';
export interface NotificationRecipientTable {
 outbox_id:string;staff_id:string;identity_id:string|null;user_id:string|null;outcome:Generated<NotificationRecipientOutcome>;
 read:Generated<boolean|null>;safe_code:Generated<string|null>;task_id:Generated<string|null>;updated_at:DefaultTimestamp;
}
export interface NotificationAttemptTable {
 id:string;outbox_id:string;attempt_no:number;phase:'SUBMIT'|'QUERY';recipient_staff_ids:string[];
 outcome:'ACCEPTED'|'REJECTED'|'UNKNOWN'|'PENDING'|'COMPLETE';task_id:Generated<string|null>;safe_code:Generated<string|null>;
 results:Generated<JsonValue>;created_at:DefaultTimestamp;
}
