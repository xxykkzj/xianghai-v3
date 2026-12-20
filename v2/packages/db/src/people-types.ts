import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue, Timestamp } from './types.js';
export interface RetentionPolicyTable {
 singleton:Generated<boolean>;identity_retention_days:Generated<number|null>;phone_retention_days:Generated<number|null>;
 export_retention_hours:Generated<number>;auto_delete_enabled:Generated<boolean>;version:Generated<number>;updated_at:DefaultTimestamp;
}
export interface PersonalExportTable {
 id:string;actor_id:string;payload_encrypted:JsonValue;person_count:number;include_full_document:boolean;created_at:DefaultTimestamp;expires_at:Timestamp;
}
