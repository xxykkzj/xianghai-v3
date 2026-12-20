import type { Generated } from 'kysely';
import type { DefaultTimestamp, Timestamp } from './types.js';
import type { OptionalTimestamp } from './inventory-types.js';
export interface DingTalkIdentityTable {id:string;corp_id:string;user_id:string;staff_id:string;created_at:DefaultTimestamp}
export interface DingTalkLoginChallengeTable {
 id:string;scope_id:string;flow:'H5_SILENT'|'PC_OAUTH';state_hash:string;browser_hash:string;
 redirect_uri:Generated<string|null>;created_at:DefaultTimestamp;expires_at:Timestamp;consumed_at:OptionalTimestamp;
}
export interface DingTalkLoginAttemptTable {
 id:string;challenge_id:string;code_hmac:string;state:Generated<'PENDING'|'SUCCEEDED'|'FAILED'>;
 staff_id:Generated<string|null>;session_id:Generated<string|null>;failure_code:Generated<string|null>;
 created_at:DefaultTimestamp;completed_at:OptionalTimestamp;
}
