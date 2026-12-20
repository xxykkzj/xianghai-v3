import type { ColumnType, Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';

export type PersonGender = 'MALE' | 'FEMALE';
export type ReservationMode = 'PERSON' | 'ROOM_BLOCK';
export type ReservationSource = 'DINGTALK' | 'FRONT_DESK' | 'WALK_IN' | 'TEAM';
export type ReservationStatus = 'ACTIVE' | 'PARTIALLY_CANCELLED' | 'CANCELLED';
export type MemberStatus = 'ACTIVE' | 'CANCELLED' | 'REMOVED';
export type StayStatus = 'RESERVED' | 'IN_HOUSE' | 'CHECKED_OUT' | 'CANCELLED' | 'UNUSED' | 'REPLACED' | 'MOVED' | 'NO_SHOW';
export type ReleaseKind = 'CANCELLED' | 'UNUSED' | 'REPLACED' | 'MOVED' | 'CHECKED_OUT' | 'NO_SHOW';
/** PostgreSQL generates this projection; commands must mutate status instead. */
type ComputedActive = ColumnType<boolean, never, never>;
interface MutableRow { id: string; version: Generated<number>; created_at: DefaultTimestamp; updated_at: DefaultTimestamp }
export interface PersonTable extends MutableRow {
  name: string; gender: PersonGender | null; phone: Generated<string | null>; archived_at: OptionalTimestamp;
  preferences:Generated<string[]>;remarks:Generated<string>;
}
export interface PersonIdentityTable {
  person_id: string; doc_type: 'CN_ID' | 'PASSPORT' | 'HK_MACAO_PERMIT' | 'TAIWAN_PERMIT'; number_encrypted: JsonValue; number_hmac: string; masked: string;
  created_at: DefaultTimestamp; updated_at: DefaultTimestamp;
}
export interface BlacklistEntryTable extends MutableRow {
  document_type:Generated<PersonIdentityTable['doc_type']|null>;number_encrypted:Generated<JsonValue|null>;document_masked:Generated<string|null>;
  name: string; dharma_name: Generated<string | null>; number_hmac: Generated<string | null>;
  phone: Generated<string | null>; reason: string; active: Generated<boolean>; created_by: Generated<string | null>;
}
export interface ReservationTable extends MutableRow {
  reference: string; source: ReservationSource; mode: ReservationMode; during: string;
  status: Generated<ReservationStatus>; contact: Generated<JsonValue>; referrer: Generated<string | null>;
  remarks: Generated<string>; created_by: Generated<string | null>; last_cancellation_event_id: Generated<string | null>;
}
export interface ReservationMemberTable extends MutableRow {
  reservation_id: string; person_id: string; name_snapshot: string; gender_snapshot: PersonGender | null;
  phone_snapshot: Generated<string | null>; document_type_snapshot: Generated<string | null>; document_masked_snapshot: Generated<string | null>;
  document_hmac_snapshot: Generated<string | null>;
  during: string; status: Generated<MemberStatus>;
  cancellation_event_id: Generated<string | null>; blacklist_entry_id: Generated<string | null>;
  blacklist_override_matches:Generated<JsonValue>;blacklist_override_person_version:Generated<number|null>;
  blacklist_override_by: Generated<string | null>; blacklist_override_reason: Generated<string | null>; blacklist_override_match_ids: Generated<string[]>;
}
export interface ReservationDraftTable extends MutableRow {
  retired_at: Generated<Date | null>;
  actor_id: string; payload_encrypted: JsonValue; reservation_id: Generated<string | null>; reservation_version: Generated<number | null>;
}
export interface ReservationEventTable {
  id: string; reservation_id: string; type: string; actor_id: Generated<string | null>;
  details: Generated<JsonValue>; occurred_at: DefaultTimestamp; recorded_at: DefaultTimestamp;
}
export interface RoomStayTable extends MutableRow {
  reservation_id: string; room_id: string; during: string; status: Generated<StayStatus>; active: ComputedActive;
  exclusive: boolean; gender_key: PersonGender; previous_stay_id: Generated<string | null>;
  release_kind: Generated<ReleaseKind | null>; release_reason: Generated<string | null>; cancellation_event_id: Generated<string | null>;
  actual_check_in_at: OptionalTimestamp; actual_check_out_at: OptionalTimestamp;
  original_during: Generated<string | null>; empty_on: Generated<string | null>;
  capacity_retained: Generated<boolean>; capacity_retention_event_id: Generated<string | null>;
}
export interface RoomStayOccupantTable extends MutableRow {
  room_stay_id: string; reservation_id: string; member_id: string; person_id: string; room_id: string; bed_id: string;
  during: string; active: Generated<boolean>; actual_check_in_at: OptionalTimestamp; actual_check_out_at: OptionalTimestamp;
  original_during: Generated<string | null>; empty_on: Generated<string | null>;
  release_kind: Generated<ReleaseKind | null>; release_reason: Generated<string | null>; previous_occupant_id: Generated<string | null>;
}
export interface BedHoldTable {
  id: string; room_stay_id: string; room_id: string; bed_id: string; occupant_id: Generated<string | null>;
  during: string; active: boolean; created_at: DefaultTimestamp;
}
export interface PersonHoldTable {
  id: string; occupant_id: string; person_id: string; during: string; active: boolean; created_at: DefaultTimestamp;
}
export interface StayEventTable {
  id: string; room_stay_id: string; reservation_event_id: Generated<string | null>; occupant_id: Generated<string | null>; type: string;
  actor_id: Generated<string | null>; details: Generated<JsonValue>; occurred_at: DefaultTimestamp; recorded_at: DefaultTimestamp;
}
export interface KeyCardTable extends MutableRow {
  room_stay_id: string; room_id: string; lock_code_snapshot: Generated<string | null>; valid: string;
  issue_kind: 'NEW' | 'COPY'; source: 'MANUAL' | 'DEVICE'; state: Generated<'ISSUED' | 'RETURNED' | 'REVOKED' | 'LOST'>;
  printed_card_number: Generated<string | null>; chip_serial: Generated<string | null>;
  serial: Generated<string | null>; issued_by: Generated<string | null>; issued_at: DefaultTimestamp;
  return_required_at: OptionalTimestamp; return_reason: Generated<'CHECKOUT' | 'EXTEND' | 'MOVE' | null>; replaces_card_id: Generated<string | null>;
}
export interface KeyCardEventTable {
  id: string; key_card_id: string; type: string; actor_id: Generated<string | null>; details: Generated<JsonValue>;
  occurred_at: DefaultTimestamp; recorded_at: DefaultTimestamp;
}
