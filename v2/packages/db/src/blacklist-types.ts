import type { Generated } from 'kysely';
import type { DefaultTimestamp, JsonValue, Timestamp } from './types.js';
export interface BlacklistCatalogTable {singleton:boolean;version:Generated<number>;updated_at:DefaultTimestamp}
export interface BlacklistImportBatchTable {
 id:string;actor_id:string;content_hmac:string;payload_encrypted:JsonValue;version:Generated<number>;
 state:Generated<'PREVIEW'|'IMPORTED'>;entry_ids:Generated<string[]>;created_at:DefaultTimestamp;expires_at:Timestamp;
}
