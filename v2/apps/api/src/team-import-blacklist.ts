import { sql } from 'kysely';
import { blacklistNameKey, blacklistPhoneKey } from './blacklist-match-keys.js';
import type { ReservationDatabase } from './reservation-common.js';
interface PreflightPerson { memberId:string; name:string; phone:string|null }
/** Same SQL normalization as the final authorization path; this only produces import warnings. */
export async function teamImportBlacklistMatches(db:ReservationDatabase,rows:readonly PreflightPerson[],hashes:ReadonlyMap<string,string>) {
 if(!rows.length)return new Map<string,{exact:boolean;matchIds:string[]}>();
 const source=JSON.stringify(rows.map(row=>({member_id:row.memberId,name:row.name,phone:row.phone,number_hmac:hashes.get(row.memberId)??null})));
 const result=await sql<{member_id:string;exact:boolean;match_ids:string[]}>`
  WITH roster AS MATERIALIZED (
   SELECT x.member_id,x.number_hmac,${blacklistNameKey(sql`x.name`)} AS name_key,${blacklistPhoneKey(sql`x.phone`)} AS phone_key
   FROM jsonb_to_recordset(${source}::jsonb) AS x(member_id uuid,name text,phone text,number_hmac text)
  ), entries AS MATERIALIZED (
   SELECT b.id,b.number_hmac,${blacklistNameKey(sql`b.name`)} AS name_key,${blacklistPhoneKey(sql`b.phone`)} AS phone_key
   FROM blacklist_entry b WHERE b.active=true
  )
  SELECT r.member_id,coalesce(bool_or((r.number_hmac IS NOT NULL AND b.number_hmac=r.number_hmac)
    OR (r.name_key=b.name_key AND r.phone_key IS NOT NULL AND r.phone_key=b.phone_key)),false) AS exact,
   (array_agg(b.id ORDER BY b.id))[1:100] AS match_ids
  FROM roster r JOIN entries b ON (r.number_hmac IS NOT NULL AND b.number_hmac=r.number_hmac) OR r.name_key=b.name_key
  GROUP BY r.member_id
 `.execute(db);
 return new Map(result.rows.map(row=>[row.member_id,{exact:row.exact,matchIds:row.match_ids}]));
}
