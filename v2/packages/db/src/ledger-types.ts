import type { Generated } from 'kysely';
import type { DefaultTimestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';

export interface CardBatchTable {
  id: string;
  recipient_name: string;
  headcount: number | null;
  card_count: number;
  expires_on: string;
  purpose: 'VISITOR' | 'GUEST' | 'GUEST_AND_LEADER';
  team_name: string;
  remarks: string;
  issued_by: string;
  issued_at: DefaultTimestamp;
  returned_count: Generated<number>;
  marked_disabled_in_lock: Generated<boolean>;
  manual_fallback: Generated<boolean>;
  needs_review: Generated<boolean>;
  source: Generated<'MANUAL'>;
}

export interface CardBatchRoomTable {
  id: string;
  batch_id: string;
  room_id: string;
  stay_id: string | null;
  added_at: DefaultTimestamp;
  removed_at: OptionalTimestamp;
  removed_by: Generated<string | null>;
  removal_reason_event_id: Generated<string | null>;
  removal_reason: Generated<string | null>;
}

export interface CardBatchNumberTable {
  batch_id: string;
  position: number;
  printed_number: string | null;
}
