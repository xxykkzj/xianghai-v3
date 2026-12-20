import type { ColumnType, Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue } from './types.js';

export type GenderPolicy = 'MALE' | 'FEMALE' | 'ANY';
export type RoomKind = 'GUEST' | 'UTILITY';
export type KeyMode = 'NONE' | 'MANUAL' | 'DEVICE';
export type ClosureType = 'MAINTENANCE' | 'RESERVED' | 'OTHER';
export type OptionalTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
interface CatalogRow {
  id: string;
  version: Generated<number>;
  archived_at: OptionalTimestamp;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}
export interface BuildingTable extends CatalogRow { name: string; key_mode: Generated<KeyMode> }
export interface FloorTable extends CatalogRow {
  building_id: string; name: string; sort_order: Generated<number>; plan_asset_id: string | null;
}
export interface RoomTypeTable extends CatalogRow {
  name: string; default_bed_count: number; gender_policy: GenderPolicy; reference_price_cents: number | null;
}
export interface RoomTable extends CatalogRow {
  building_id: string; floor_id: string; room_type_id: string | null;
  number: string; kind: RoomKind; gender_policy: GenderPolicy | null;
  lock_code: string | null; tags: Generated<string[]>;
  map_x: number | null; map_y: number | null; map_width: number | null; map_height: number | null;
}
export interface BedTable {
  id: string; room_id: string; label: string; active: Generated<boolean>; created_at: DefaultTimestamp;
}
export interface RoomClosureTable {
  id: string; room_id: string; during: string; type: ClosureType; reason: string;
  active: Generated<boolean>; version: Generated<number>; created_by: string | null; created_at: DefaultTimestamp;
  cancelled_at: OptionalTimestamp; cancelled_by: string | null; cancel_reason: string | null;
}
export interface PlanAssetTable {
  id: string; data: Buffer; digest: string; content_type: 'image/png'; width: number; height: number;
  created_by: string | null; created_at: DefaultTimestamp;
}
export interface InventoryImportBatchTable {
  retired_at: Generated<Date | null>;
  id: string; actor_id: string; content_hash: string; normalized_rows: JsonValue; preview: JsonValue;
  expected_versions: JsonValue; state: Generated<'PREVIEW' | 'IMPORTED'>;
  imported_response: JsonValue | null; created_at: DefaultTimestamp;
  expires_at: ColumnType<Date, Date | string, Date | string>; imported_at: OptionalTimestamp;
}
