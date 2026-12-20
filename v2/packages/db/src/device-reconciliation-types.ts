import type { DefaultTimestamp } from './types.js';
export interface DeviceCommandReconciliationTable {
 id:string; command_id:string; read_command_id:string; actor_id:string;
 decision:'REGISTER_CARD'|'ALLOW_REISSUE'; key_card_id:string|null; after_report:boolean|null;
 confirmed_count:number; unverified_count:number; request_hash:string; reason:string; created_at:DefaultTimestamp;
}

export interface DeviceCommandReadReconciliationTable { read_command_id:string; command_id:string }
