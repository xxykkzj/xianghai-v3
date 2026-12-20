import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export interface DeviceMovePreparationTable {
 id:string; actor_id:string; desk_id:string; reservation_id:string; source_stay_id:string; source_room_id:string; target_room_id:string; target_stay_id:string;
 move:JsonValue; move_hash:string; reason_event_id:Generated<string|null>; during:string; lock_code:string; expiry_local_time:string; created_at:DefaultTimestamp; consumed_at:OptionalTimestamp;
}
export interface DeviceMoveCommandTable { command_id:string; preparation_id:string }
export interface DeviceMoveCardTable {
 id:string; preparation_id:string; command_id:string; chip_serial:string; valid:string; observed_at:DefaultTimestamp; read_command_id:string|null; key_card_id:Generated<string|null>;
}
export interface DeviceMoveCardFactTable { card_id:string; command_id:string; ordinal:number }
export interface DeviceMoveReconciliationTable {
 id:string; preparation_id:string; command_id:string; read_command_id:string; decision:'REGISTER_CARD'|'ALLOW_REISSUE'; card_id:string|null; request_hash:string; reason:string; confirmed_count:number; unverified_count:number; created_at:DefaultTimestamp;
}
