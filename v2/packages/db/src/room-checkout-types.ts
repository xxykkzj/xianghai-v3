import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
/** Independent per-room physical action; never rewrites an original stay/card fact. */
export interface RoomCheckoutIntentTable {
 id: string; room_id: string; source_event_id: string | null; actor_id: string | null;
 previous_intent_id: Generated<string | null>;
 departing_stay_ids: Generated<string[]>;
 occurrence_kind: 'NOW' | 'BACKFILL'; desk_id: Generated<string | null>; command_id: Generated<string | null>;
 version: Generated<number>; created_at: DefaultTimestamp; execution_snapshot: Generated<JsonValue | null>;
 captured_at: OptionalTimestamp; completed_at: OptionalTimestamp; completed_by: Generated<string | null>;
 cancelled_at: OptionalTimestamp; cancellation_reason: Generated<string | null>;
 completion_kind: Generated<'DEVICE' | 'MANUAL' | null>;
}
