import type { Database } from '@hms/db';
import type { Transaction } from 'kysely';
/** Acquire before any person row/HMAC lock. Admin catalog/identity writes never lock reservation or room rows. */
export async function lockBlacklistCatalog(db:Transaction<Database>,mode:'share'|'update'){
 const query=db.selectFrom('blacklist_catalog').select('version').where('singleton','=',true);
 return (mode==='share'?query.forShare():query.forUpdate()).executeTakeFirstOrThrow();
}
