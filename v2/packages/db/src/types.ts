import type { CardBatchTable, CardBatchRoomTable, CardBatchNumberTable, CardLedgerImportPreviewTable } from './ledger-types.js';
import type { EmployeeAccountTable, AccountRateTable } from './account-types.js';
import type { LegacyImportRunTable, LegacyImportMapTable, LegacyImportDifferenceTable, ReservationRoomDemandTable } from './legacy-types.js';
import type { OperationalRunTable, RetentionRunTable } from './operations-types.js';
import type { RetentionPolicyTable, PersonalExportTable } from './people-types.js';
import type { BlacklistCatalogTable, BlacklistImportBatchTable } from './blacklist-types.js';
import type { DeviceMovePreparationTable, DeviceMoveCommandTable, DeviceMoveCardTable, DeviceMoveCardFactTable, DeviceMoveReconciliationTable } from './device-move-types.js';
import type { RoomCheckoutIntentTable } from './room-checkout-types.js';
import type { DeviceCommandReconciliationTable, DeviceCommandReadReconciliationTable } from './device-reconciliation-types.js';
import type { DeviceCommandTable, DeviceCommandResultTable, DeviceCommandCardTable } from './device-command-types.js';
import type { DeviceDeskTable, DeviceDeskBuildingTable, DeviceDeskStaffTable, DevicePairingTable, DeviceTable, DeviceOperationTable } from './device-types.js';
import type { DingTalkIdentityTable, DingTalkLoginChallengeTable, DingTalkLoginAttemptTable } from './dingtalk-types.js';
import type { ApprovalInboxTable, ApprovalEventTable, ApprovalPayloadRevisionTable, ApprovalRowMapTable, ApprovalCorrectionDraftTable, ApprovalAttemptTable, ApprovalMappingTable, ApprovalBackfillTable } from './approval-types.js';
import type { NotificationSettingsTable, NotificationTemplateTable, NotificationDeliveryTable, NotificationRecipientTable, NotificationAttemptTable } from './notification-types.js';
import type { WechatBindingTable, WechatInvitationTable, MiniSessionTable, MiniAuthAttemptTable } from './auth-types.js';
import type { TeamTable, TeamCategoryTable, TeamRosterImportBatchTable, TeamRosterImportRowTable } from './team-types.js';
import type { TaskTable, TaskSourceTable, StaySettingsTable, StayRuleExecutionTable, StayRuleFailureTable } from './stay-types.js';
import type { PersonTable, PersonIdentityTable, BlacklistEntryTable, ReservationTable, ReservationMemberTable, ReservationDraftTable, ReservationEventTable, RoomStayTable, RoomStayOccupantTable, BedHoldTable, PersonHoldTable, StayEventTable, KeyCardTable, KeyCardEventTable } from './reservation-types.js';
import type { BedTable, BuildingTable, FloorTable, InventoryImportBatchTable, PlanAssetTable, RoomClosureTable, RoomTable, RoomTypeTable } from './inventory-types.js';
import type { ColumnType, Generated } from 'kysely';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type Timestamp = ColumnType<Date, Date | string, Date | string>;
export type DefaultTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;
export type StaffRole = 'FRONT_DESK' | 'HOUSEKEEPING' | 'ADMIN';
export interface StaffTable {
  id: string;
  name: string;
  status: Generated<'ACTIVE' | 'DISABLED'>;
  dingtalk_user_id: string | null;
  created_at: DefaultTimestamp;
}
export interface StaffRoleTable { staff_id: string; role: StaffRole }
export interface SessionTable {
  id: string; token_hash: string; staff_id: string; csrf_hash: string;
  expires_at: Timestamp; revoked_at: Generated<Date | null>; created_at: DefaultTimestamp;
}
export interface IdempotencyTable {
  actor_id: string; operation: string; key: string; request_hash: string;
  response: JsonValue; status_code: number; created_at: DefaultTimestamp;
}
export interface AuditEventTable {
  id: Generated<string>; actor_id: string | null; action: string; entity_type: string;
  entity_id: string; before_after: JsonValue; request_id: string;
  occurred_at: DefaultTimestamp; recorded_at: DefaultTimestamp;
}
export interface OutboxTable {
  id: Generated<string>; topic: string; payload: JsonValue;
  state: Generated<'PENDING' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'SKIPPED'>; attempts: Generated<number>;
  version: Generated<number>; updated_at: DefaultTimestamp; next_attempt_at: Generated<Date | null>;
  last_error: string | null; created_at: DefaultTimestamp; completed_at: Timestamp | null;
}
export interface EnvironmentMarkerTable {
  singleton: Generated<boolean>; purpose: 'UAT' | 'TEST' | 'PRODUCTION'; token_hash: string; recovery_required: Generated<boolean>; recovery_backup_id: Generated<string | null>; recovery_manifest_sha: Generated<string | null>;
  created_at: DefaultTimestamp;
}
export interface Database {
  card_batch: CardBatchTable;
  card_batch_room: CardBatchRoomTable;
  card_batch_number: CardBatchNumberTable;
  card_ledger_import_preview: CardLedgerImportPreviewTable;
  employee_account: EmployeeAccountTable; account_rate: AccountRateTable;
  legacy_import_run: LegacyImportRunTable; legacy_import_map: LegacyImportMapTable; legacy_import_difference: LegacyImportDifferenceTable; reservation_room_demand: ReservationRoomDemandTable;
  operational_run: OperationalRunTable; retention_run: RetentionRunTable;
  retention_policy:RetentionPolicyTable;personal_export:PersonalExportTable;blacklist_catalog:BlacklistCatalogTable;blacklist_import_batch:BlacklistImportBatchTable;
 device_move_preparation: DeviceMovePreparationTable; device_move_command: DeviceMoveCommandTable; device_move_card: DeviceMoveCardTable; device_move_card_fact: DeviceMoveCardFactTable; device_move_reconciliation: DeviceMoveReconciliationTable;
  room_checkout_intent: RoomCheckoutIntentTable;
  device_command_reconciliation: DeviceCommandReconciliationTable;
  device_command_read_reconciliation: DeviceCommandReadReconciliationTable;
  device_command: DeviceCommandTable; device_command_result: DeviceCommandResultTable; device_command_card: DeviceCommandCardTable;
  device_desk: DeviceDeskTable; device_desk_building: DeviceDeskBuildingTable; device_desk_staff: DeviceDeskStaffTable;
  device_pairing: DevicePairingTable; device: DeviceTable; device_operation: DeviceOperationTable;
  dingtalk_identity: DingTalkIdentityTable; dingtalk_login_challenge: DingTalkLoginChallengeTable; dingtalk_login_attempt: DingTalkLoginAttemptTable;
  approval_inbox: ApprovalInboxTable; approval_event: ApprovalEventTable; approval_payload_revision: ApprovalPayloadRevisionTable;
  approval_row_map: ApprovalRowMapTable; approval_correction_draft: ApprovalCorrectionDraftTable; approval_attempt: ApprovalAttemptTable;
  approval_mapping: ApprovalMappingTable; approval_backfill: ApprovalBackfillTable;
  notification_settings: NotificationSettingsTable; notification_template: NotificationTemplateTable; notification_delivery: NotificationDeliveryTable;
  notification_recipient: NotificationRecipientTable; notification_attempt: NotificationAttemptTable;
  wechat_binding: WechatBindingTable; invitation: WechatInvitationTable; mini_session: MiniSessionTable; mini_auth_attempt: MiniAuthAttemptTable;
  team: TeamTable; team_category: TeamCategoryTable; team_roster_import_batch: TeamRosterImportBatchTable; team_roster_import_row: TeamRosterImportRowTable;
  task: TaskTable; task_source: TaskSourceTable; stay_settings: StaySettingsTable; stay_rule_execution: StayRuleExecutionTable; stay_rule_failure: StayRuleFailureTable;
  person: PersonTable; person_identity: PersonIdentityTable; blacklist_entry: BlacklistEntryTable;
  reservation: ReservationTable; reservation_member: ReservationMemberTable; reservation_draft: ReservationDraftTable;
  reservation_event: ReservationEventTable; room_stay: RoomStayTable; room_stay_occupant: RoomStayOccupantTable;
  bed_hold: BedHoldTable; person_hold: PersonHoldTable; stay_event: StayEventTable;
  key_card: KeyCardTable; key_card_event: KeyCardEventTable;
  building: BuildingTable; floor: FloorTable; room_type: RoomTypeTable; room: RoomTable; bed: BedTable;
  room_closure: RoomClosureTable; plan_asset: PlanAssetTable; inventory_import_batch: InventoryImportBatchTable;
  staff: StaffTable; staff_role: StaffRoleTable; session: SessionTable;
  idempotency: IdempotencyTable; audit_event: AuditEventTable; outbox: OutboxTable;
  environment_marker: EnvironmentMarkerTable;
}
