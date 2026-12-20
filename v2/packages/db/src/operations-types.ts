import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue, Timestamp } from './types.js';
export type OperationalKind='BACKUP'|'RESTORE';
export type OperationalState='RUNNING'|'SUCCEEDED'|'FAILED';
export interface OperationalRunTable {
 id:string;kind:OperationalKind;period:string;state:OperationalState;attempts:Generated<number>;
 started_at:Timestamp;lease_until:Timestamp;finished_at:Generated<Date|null>;
 error_code:Generated<'BACKUP_FAILED'|'RESTORE_FAILED'|'RUN_INTERRUPTED'|null>;
 artifact_id:Generated<string|null>;metadata:Generated<JsonValue>;
}
export interface RetentionRunTable {
 id:string;actor_id:string;snapshot:string;cutoff:Timestamp;manifest:JsonValue;state:'PREVIEW'|'COMPLETED';
 created_at:DefaultTimestamp;completed_at:Generated<Date|null>;
}
