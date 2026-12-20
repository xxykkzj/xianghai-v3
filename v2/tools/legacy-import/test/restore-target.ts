import {createHash,randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {createDatabase,migrate,initializeEnvironment} from '@hms/db';
import {prepareTestDatabase} from '@hms/db/testing';
import {inspectDatabaseUrl} from '@hms/db/safety';
/** An explicitly supplied empty restore target is never dropped. Only the default freshly created database is owned. */
export async function prepareRestoreTarget(primary:Pool,primaryUrl:string,explicit:string|undefined,marker:string){
 if(explicit!==undefined){
  const target=inspectDatabaseUrl(explicit,'test'),source=inspectDatabaseUrl(primaryUrl,'test');
  if(!['127.0.0.1','localhost','[::1]'].includes(new URL(explicit).hostname))throw new Error('LEGACY_RESTORE_TARGET_NOT_LOCAL');
  if(target.database===source.database)throw new Error('LEGACY_RESTORE_TARGET_MUST_BE_DISTINCT');
  const handle=await prepareTestDatabase({connectionString:explicit});
  try{const environment=await handle.db.selectFrom('environment_marker').select('token_hash').executeTakeFirstOrThrow();return {db:handle.db,pool:handle.pool,connectionString:explicit,markerHash:environment.token_hash,close:handle.close};}
  catch(error:unknown){await handle.close();throw error;}
 }
 const name=`hms_migration_test_restore_${randomUUID().replaceAll('-','')}`,url=new URL(primaryUrl);url.pathname='/'+name;
 await primary.query(`CREATE DATABASE ${name}`);const handle=createDatabase(url.toString());
 try{await migrate(handle.pool);await initializeEnvironment(handle.pool,url.toString(),'TEST',marker);return {db:handle.db,pool:handle.pool,connectionString:url.toString(),markerHash:createHash('sha256').update(marker).digest('hex'),close:async()=>{await handle.destroy();await primary.query(`DROP DATABASE ${name}`);}};}
 catch(error:unknown){try{await handle.destroy();}finally{await primary.query(`DROP DATABASE ${name}`);}throw error;}
}
