import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue, Timestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export interface DeviceDeskTable {
 id:string;name:string;version:Generated<number>;active:Generated<boolean>;created_by:string;created_at:DefaultTimestamp;updated_at:DefaultTimestamp;
}
export interface DeviceDeskBuildingTable {desk_id:string;building_id:string}
export interface DeviceDeskStaffTable {desk_id:string;staff_id:string}
export interface DevicePairingTable {
 id:string;desk_id:string;code_digest:string;created_by:string;created_at:DefaultTimestamp;expires_at:Timestamp;
 consumed_at:OptionalTimestamp;consumed_device_id:Generated<string|null>;claim_key:Generated<string|null>;claim_hash:Generated<string|null>;
 revoked_at:OptionalTimestamp;revoked_by:Generated<string|null>;
}
export interface DeviceTable {
 id:string;desk_id:string;pairing_id:string;secret_digest:string;version:Generated<number>;program_version:string;
 adapter_state:Generated<'READY'|'OFFLINE'|'ERROR'|'UNKNOWN'>;last_seen_at:OptionalTimestamp;created_at:DefaultTimestamp;revoked_at:OptionalTimestamp;revoked_by:Generated<string|null>;
}
export interface DeviceOperationTable {device_id:string;key:string;operation:string;request_hash:string;response:JsonValue;status_code:number;created_at:DefaultTimestamp}
