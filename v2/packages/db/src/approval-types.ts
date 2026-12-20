import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue, Timestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export type ApprovalProcessingState='RECEIVED'|'PROCESSING'|'NEEDS_ACTION'|'CREATED'|'IGNORED'|'REVOKED';
export type ApprovalSourceState='UNKNOWN'|'RUNNING'|'AGREED'|'REFUSED'|'REVOKED';
export interface ApprovalInboxTable {
 effective_total:Generated<number|null>;registered_count:Generated<number|null>;closed_at:OptionalTimestamp;
 id:string;scope_id:string;instance_id:string;template_id:string;version:Generated<number>;
 source_state:Generated<ApprovalSourceState>;processing_state:Generated<ApprovalProcessingState>;
 reservation_id:Generated<string|null>;revoked_at:OptionalTimestamp;received_at:DefaultTimestamp;updated_at:DefaultTimestamp;
 mapping_id:Generated<string|null>;mapping_version:Generated<number|null>;
 source_revision_id:Generated<string|null>;normalized_revision_id:Generated<string|null>;
 approval_link:Generated<string|null>;issues:Generated<JsonValue>;claim_token:Generated<string|null>;lease_until:OptionalTimestamp;
}
export interface ApprovalEventTable {
 id:string;scope_id:string;event_id:string;message_id:string;inbox_id:string;action:'START'|'AGREE'|'REFUSE'|'REVOKE'|'OTHER';
 occurred_at:Timestamp;received_at:DefaultTimestamp;payload_revision_id:Generated<string|null>;safe_error_code:Generated<string|null>;
}
export interface ApprovalPayloadRevisionTable {
 id:string;inbox_id:string;kind:'RAW'|'NORMALIZED'|'CORRECTION';version:number;mapping_version:Generated<number|null>;
 payload_encrypted:JsonValue;identity_fingerprints:Generated<JsonValue>;content_hmac:Generated<string|null>;actor_id:Generated<string|null>;created_at:DefaultTimestamp;
}
export interface ApprovalRowMapTable {inbox_id:string;source_revision_id:string;row_id:string;original_row_number:number;source_row_key:Generated<string|null>;member_id:Generated<string|null>}
export interface ApprovalCorrectionDraftTable {
 id:string;actor_id:string;inbox_id:string;inbox_version:number;source_revision_id:string;mapping_version:number;version:Generated<number>;
 payload_revision_id:string;consumed_at:OptionalTimestamp;created_at:DefaultTimestamp;updated_at:DefaultTimestamp;
}
export interface ApprovalAttemptTable {
 id:string;inbox_id:string;phase:'FETCH'|'PARSE'|'CREATE'|'RECOMMEND'|'SOURCE';
 outcome:'SUCCEEDED'|'FAILED'|'SKIPPED';safe_code:Generated<string|null>;actor_id:Generated<string|null>;
 revision_id:Generated<string|null>;event_id:Generated<string|null>;created_at:DefaultTimestamp;
}
export interface ApprovalMappingTable {
 id:string;scope_id:string;template_id:string;version:Generated<number>;enabled:Generated<boolean>;
 mapping:JsonValue;created_by:string;updated_by:string;created_at:DefaultTimestamp;updated_at:DefaultTimestamp;
}
export interface ApprovalBackfillTable {
 id:string;scope_id:string;actor_id:string;from_at:Timestamp;to_at:Timestamp;
 state:Generated<'PENDING'|'RUNNING'|'COMPLETED'|'FAILED'>;version:Generated<number>;template_ids:string[];
 template_index:Generated<number>;cursor_encrypted:Generated<JsonValue|null>;received_count:Generated<number>;scanned_count:Generated<number>;completed_at:OptionalTimestamp;
 safe_error_code:Generated<string|null>;created_at:DefaultTimestamp;updated_at:DefaultTimestamp;
}
