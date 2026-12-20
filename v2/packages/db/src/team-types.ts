import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue, Timestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export interface TeamCategoryTable {
  id: string; name: string; version: Generated<number>; archived_at: OptionalTimestamp;
  created_at: DefaultTimestamp; updated_at: DefaultTimestamp;
}
export interface TeamTable {
  id: string; reservation_id: string; name: string; category_id: string; category_name_snapshot: string;
  version: Generated<number>; created_at: DefaultTimestamp; updated_at: DefaultTimestamp;
}
export interface TeamRosterImportBatchTable {
  retired_at: Generated<Date | null>;
  id: string; actor_id: string; draft_id: string; expected_draft_version: number; content_hmac: string;
  payload_encrypted: JsonValue; row_count: number; version: Generated<number>; state: Generated<'PREVIEW' | 'IMPORTED'>;
  imported_draft_version: Generated<number | null>; imported_response: Generated<JsonValue>;
  created_at: DefaultTimestamp; expires_at: Timestamp; imported_at: OptionalTimestamp;
}
/** No raw cell values: complete rows and detailed validation remain inside the authenticated batch envelope. */
export interface TeamRosterImportRowTable {
  batch_id: string; row_number: number; member_id: string; valid: boolean; error_codes: Generated<string[]>;
}
