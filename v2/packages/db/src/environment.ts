import { createHash, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { assertActualDatabase, assertEmptyDatabase, inspectDatabaseUrl, type DatabasePurpose } from './safety.js';
import { migrate } from './migrate.js';

export function markerDigest(token: string): string {
  if (token.length < 24) throw new Error('ENVIRONMENT_MARKER_INVALID: 环境标记至少需要 24 个字符');
  return createHash('sha256').update(token).digest('hex');
}
export async function initializeEnvironment(pool: Pool, connectionString: string, purpose: 'UAT' | 'TEST', token: string): Promise<void> {
  const expected = inspectDatabaseUrl(connectionString, purpose === 'UAT' ? 'uat' : 'test');
  const tokenHash = markerDigest(token);
  const client = await pool.connect();
  try {
    await assertActualDatabase(client, expected.database, purpose === 'UAT' ? 'uat' : 'test');
    await client.query('INSERT INTO environment_marker(singleton,purpose,token_hash) VALUES(true,$1,$2)', [purpose, tokenHash]);
  } finally { client.release(); }
}

/** Read-only startup guard. Recovery copies remain quarantined until separately reconciled. */
export async function validateEnvironment(pool: Pool, connectionString: string, purpose: DatabasePurpose, token?: string,
  options: { allowRecovery?: boolean } = {}): Promise<{ purpose: 'TEST' | 'UAT' | 'PRODUCTION'; recoveryRequired: boolean }> {
  const expected=inspectDatabaseUrl(connectionString,purpose);
  if(expected.database.includes('_restore_')&&!options.allowRecovery)throw new Error('RESTORE_RECONCILIATION_REQUIRED: 恢复副本不能启动业务或外部作业');
  const expectedPurpose=purpose==='production'?'PRODUCTION':purpose==='uat'?'UAT':'TEST';
  const digest=purpose==='test'?undefined:markerDigest(token??'');
  const client=await pool.connect();
  try {
    await assertActualDatabase(client,expected.database,purpose);
    const relation=await client.query<{relkind:string}>("SELECT c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='environment_marker'");
    if(relation.rows[0]?.relkind!=='r')throw new Error('ENVIRONMENT_MARKER_REQUIRED: 请先完成明确用途的初始化');
    const {rows}=await client.query<{purpose:string;token_hash:string;recovery_required:boolean}>('SELECT purpose,token_hash,recovery_required FROM public.environment_marker WHERE singleton=true');
    const marker=rows[0];
    if(!marker||marker.purpose!==expectedPurpose||(digest!==undefined&&(marker.token_hash.length!==digest.length||!timingSafeEqual(Buffer.from(marker.token_hash),Buffer.from(digest)))))throw new Error('ENVIRONMENT_MARKER_REQUIRED: 数据库用途或可信标记不匹配');
    if(marker.recovery_required&&!options.allowRecovery)throw new Error('RESTORE_RECONCILIATION_REQUIRED: 恢复副本尚未核对，禁止启动业务和外部作业');
    return {purpose:expectedPurpose,recoveryRequired:marker.recovery_required};
  }finally{client.release();}
}

/** Explicit first installation only; application startup never calls this function. */
export async function bootstrapProductionDatabase(pool:Pool,connectionString:string,token:string,migrationsDir?:string):Promise<string[]>{
 const expected=inspectDatabaseUrl(connectionString,'production');const digest=markerDigest(token);const client=await pool.connect();
 try{
  await assertActualDatabase(client,expected.database,'production');
  await client.query('SELECT pg_advisory_lock(734918238412975::bigint)');
  await assertEmptyDatabase(client);
  const applied=await migrate(pool,migrationsDir);
  await client.query("INSERT INTO environment_marker(singleton,purpose,token_hash) VALUES(true,'PRODUCTION',$1)",[digest]);
  return applied;
 }finally{try{await client.query('SELECT pg_advisory_unlock(734918238412975::bigint)');}finally{client.release();}}
}

export async function migrateEnvironmentDatabase(pool:Pool,connectionString:string,purpose:'uat'|'production',token:string,migrationsDir?:string):Promise<string[]>{
 const expected=inspectDatabaseUrl(connectionString,purpose);if(expected.database.includes('_restore_'))throw new Error('RESTORE_RECONCILIATION_REQUIRED');const digest=markerDigest(token);const client=await pool.connect();
 try{
  await assertActualDatabase(client,expected.database,purpose);
  const relation=await client.query<{relkind:string}>("SELECT c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='environment_marker'");
  if(relation.rows[0]?.relkind!=='r')throw new Error('ENVIRONMENT_MARKER_REQUIRED: 请先完成明确用途的初始化');
  // Only the migration gate reads the pre-0029 marker shape. migrate verifies every
  // existing SQL checksum as a strict prefix before applying any new migration.
  const {rows}=await client.query<{purpose:string;token_hash:string;recovery:unknown}>("SELECT purpose,token_hash,to_jsonb(m)->'recovery_required' AS recovery FROM public.environment_marker m WHERE singleton=true");
  const marker=rows[0];
  if(!marker||marker.purpose!==(purpose==='production'?'PRODUCTION':'UAT')||marker.token_hash.length!==digest.length||!timingSafeEqual(Buffer.from(marker.token_hash),Buffer.from(digest)))throw new Error('ENVIRONMENT_MARKER_REQUIRED: 数据库用途或可信标记不匹配');
  if(marker.recovery!==null&&marker.recovery!==false)throw new Error('RESTORE_RECONCILIATION_REQUIRED: 恢复副本尚未核对');
  return await migrate(pool,migrationsDir);
 }finally{client.release();}
}
