import type { Database } from '@hms/db';
import type { Kysely } from 'kysely';
import { summarizeOperations } from '../../../tools/ops/src/schedule.js';
export async function readOperationsHealth(db:Kysely<Database>,now=new Date()){
 const rows=(await Promise.all((['BACKUP','RESTORE'] as const).flatMap(kind=>{
  const query=db.selectFrom('operational_run').select(['kind','period','state','started_at','finished_at','lease_until']).where('kind','=',kind).orderBy('started_at','desc').orderBy('id','desc').limit(1);
  return [query.execute(),query.where('state','=','SUCCEEDED').execute()];
 }))).flat();
 const marker=await db.selectFrom('environment_marker').select('recovery_required').where('singleton','=',true).executeTakeFirstOrThrow();
 return summarizeOperations(rows,now,marker.recovery_required);
}
