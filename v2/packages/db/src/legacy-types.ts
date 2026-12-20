import type {Generated} from 'kysely';
import type {DefaultTimestamp,JsonValue} from './types.js';
export interface LegacyImportRunTable {id:string;namespace:string;snapshot_fingerprint:string;schema_fingerprint:string;supplement_fingerprint:string;transform_version:'legacy-v1';state:'APPLIED'|'NEEDS_REVIEW';counts:JsonValue;created_at:DefaultTimestamp}
export interface LegacyImportMapTable {namespace:string;entity:string;source_key:string;target_id:string;run_id:string;source_fingerprint:string;target_fingerprint:string;created_at:DefaultTimestamp}
export interface LegacyImportDifferenceTable {run_id:string;entity:string;source_key:string;code:string;severity:'UNBOUND'}
export interface ReservationRoomDemandTable {id:string;reservation_id:string;room_type_id:string;during:string;room_count:number;gender_key:'MALE'|'FEMALE'|null;state:Generated<'UNALLOCATED'|'ALLOCATED'|'CANCELLED'>;version:Generated<number>;created_at:DefaultTimestamp}
