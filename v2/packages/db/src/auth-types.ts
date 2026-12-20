import type { Generated } from 'kysely';
import type { DefaultTimestamp, Timestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export interface WechatBindingTable {
  id:string; staff_id:string; openid_hmac:string; version:Generated<number>;
  created_at:DefaultTimestamp; revoked_at:OptionalTimestamp; revoked_by:Generated<string|null>;
}
export interface WechatInvitationTable {
  id:string; staff_id:string; code_hmac:string; created_by:string; created_at:DefaultTimestamp; expires_at:Timestamp;
  consumed_at:OptionalTimestamp; consumed_binding_id:Generated<string|null>; revoked_at:OptionalTimestamp;
}
export interface MiniSessionTable {
  id:string; token_hash:string; code_hmac:string; openid_hmac:string; binding_id:Generated<string|null>;
  purpose:'BIND'|'HOUSEKEEPING'; created_at:DefaultTimestamp; expires_at:Timestamp; revoked_at:OptionalTimestamp;
}
export interface MiniAuthAttemptTable {
  id:string; code_hmac:string; state:Generated<'PENDING'|'SUCCEEDED'|'FAILED'>;
  session_id:Generated<string|null>; created_at:DefaultTimestamp;
}
