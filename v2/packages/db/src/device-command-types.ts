import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export interface DeviceCommandTable {
  id: string; desk_id: string; target_device_id: string; actor_id: string;
  room_id: string | null; room_stay_id: string | null; key_card_id: string | null;
  kind: 'ISSUE' | 'READ' | 'DISABLE' | 'CHECKOUT'; state: Generated<'PENDING' | 'CLAIMED' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN'>;
  payload: JsonValue; context: JsonValue; created_at: DefaultTimestamp; claimed_at: OptionalTimestamp; unknown_after: OptionalTimestamp; finished_at: OptionalTimestamp;
  business_applied_at: OptionalTimestamp;
  business_state: Generated<'PENDING' | 'APPLIED' | 'REQUIRES_RECONCILIATION' | 'NO_CHANGE'>; business_error: Generated<string | null>;
}
export interface DeviceCommandResultTable { command_id: string; result_hash: string; result: JsonValue; reported_at: DefaultTimestamp }
export interface DeviceCommandCardTable { command_id: string; ordinal: number; chip_serial: string; valid: string; key_card_id: Generated<string | null>; binding_error: Generated<string | null>; voided_at: OptionalTimestamp; voided_checkout_intent_id: Generated<string | null> }
