import type { Pool } from 'pg';
/** Read-only manual back-entry ledger. No business payload or personal value leaves the database. */
export async function cutoverChanges(pool:Pool,from:Date,to:Date){
 if(!Number.isFinite(from.getTime())||!Number.isFinite(to.getTime())||from>=to)throw new Error('CUTOVER_RANGE_INVALID');
 const client=await pool.connect();try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const result=await client.query<{recordType:string;id:string;action:string;occurredAt:Date}>(`SELECT 'audit' AS "recordType",id::text,action,recorded_at AS "occurredAt" FROM audit_event WHERE recorded_at>$1 AND recorded_at<=$2
 UNION ALL SELECT 'reservation_event',id::text,type,recorded_at FROM reservation_event WHERE recorded_at>$1 AND recorded_at<=$2
 UNION ALL SELECT 'device_command',id::text,kind||':'||state,greatest(created_at,claimed_at,finished_at,business_applied_at) FROM device_command WHERE greatest(created_at,claimed_at,finished_at,business_applied_at)>$1 AND greatest(created_at,claimed_at,finished_at,business_applied_at)<=$2
 UNION ALL SELECT 'task',id::text,type||':'||status,updated_at FROM task WHERE updated_at>$1 AND updated_at<=$2
 ORDER BY "occurredAt","recordType",id LIMIT 10001`,[from,to]);
  if(result.rows.length>10000)throw new Error('CUTOVER_RANGE_TOO_LARGE');await client.query('COMMIT');
  return{from:from.toISOString(),to:to.toISOString(),count:result.rows.length,records:result.rows.map(row=>({...row,occurredAt:row.occurredAt.toISOString()})),requiresManualReentry:true as const};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
