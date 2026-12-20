import { backupKeyConfig,assertBackupKeyIsolation } from './key-config.js';
import { cutoverChanges } from './cutover.js';
import { fileURLToPath } from 'node:url';
import { createDatabase, bootstrapProductionDatabase, verifyMigrations } from '@hms/db';
import { validateEnvironment } from '../../../packages/db/src/environment.js';
import { personalDataConfig } from '../../../apps/api/src/personal-data.js';
import { deploymentDatabaseConfiguration } from '../../../apps/api/src/deployment-config.js';
import { readOperationsHealth } from '../../../apps/api/src/operations-health.js';
import { createBackup, restoreBackup } from './backup.js';
import { runScheduledOperation } from './schedule.js';
import { previewRetention, applyRetention } from './retention.js';
import { previewRecovery, resumeRecovery } from './recovery.js';
const migrationsDir=fileURLToPath(new URL('./migrations/',import.meta.url));
const env=(name:string)=>{const value=process.env[name];if(!value)throw new Error('OPS_CONFIG_REQUIRED');return value;};
const key=(name:string)=>{const value=env(name);if(!/^[a-f0-9]{64}$/u.test(value))throw new Error('OPS_KEY_INVALID');return Buffer.from(value,'hex');};

const output=(value:unknown)=>process.stdout.write(JSON.stringify(value)+'\n');
async function main(){
 const [command,...args]=process.argv.slice(2);if(!command||args.some(value=>value.startsWith('--')))throw new Error('OPS_COMMAND_INVALID');
 const connectionString=env('DATABASE_URL'),configuration=deploymentDatabaseConfiguration(),handle=createDatabase(connectionString);
 try{
  if(command==='init-production'){if(args.length||configuration.databasePurpose!=='production')throw new Error('OPS_COMMAND_INVALID');output({applied:await bootstrapProductionDatabase(handle.pool,connectionString,configuration.markerToken,migrationsDir)});return;}
  if(command==='health'){if(args.length)throw new Error('OPS_COMMAND_INVALID');await verifyMigrations(handle.pool,migrationsDir);await validateEnvironment(handle.pool,connectionString,configuration.databasePurpose,configuration.markerToken,{allowRecovery:true});output(await readOperationsHealth(handle.db));return;}
  const personal=personalDataConfig();if(!personal)throw new Error('OPS_PERSONAL_KEYS_REQUIRED');const keys=backupKeyConfig(personal),directory=env('V2_BACKUP_DIRECTORY');
  const common={connectionString,purpose:configuration.databasePurpose,markerToken:configuration.markerToken,directory,keys,personal,migrationsDir};
  if(command==='restore'){
   if(args.length!==2||configuration.databasePurpose==='production')throw new Error('OPS_COMMAND_INVALID');
   output(await restoreBackup({...common,purpose:configuration.databasePurpose,markerToken:configuration.markerToken,backupId:args[0]!,expectedArchiveSha:args[1]!,expectedSourceMarkerToken:env('V2_RESTORE_SOURCE_MARKER')}));return;
  }
  if(command.startsWith('recovery-')||command.startsWith('retention-'))assertBackupKeyIsolation(keys,personal,key('V2_OPS_CONFIRMATION_KEY'));
  if(command==='recovery-preview'||command==='recovery-resume'){
   if(configuration.databasePurpose==='production'||args.length!==(command==='recovery-preview'?2:4)||command==='recovery-resume'&&args[3]!=='CONFIRM_NO_UNRESOLVED_EXTERNAL_EFFECTS')throw new Error('OPS_COMMAND_INVALID');
   const context={connectionString,purpose:configuration.databasePurpose,markerToken:configuration.markerToken,actorId:env('V2_OPS_ACTOR_ID'),key:key('V2_OPS_CONFIRMATION_KEY'),backupId:args[0]!,manifestSha:args[1]!,migrationsDir};
   output(command==='recovery-preview'?await previewRecovery(handle.pool,context):await resumeRecovery(handle.pool,context,{snapshot:args[2]!,confirmed:true}));return;
  }
  await validateEnvironment(handle.pool,connectionString,configuration.databasePurpose,configuration.markerToken);await verifyMigrations(handle.pool,migrationsDir);
  if(command==='rollback-ledger'){if(args.length!==2)throw new Error('OPS_COMMAND_INVALID');output(await cutoverChanges(handle.pool,new Date(args[0]!),new Date(args[1]!)));return;}
  if(command==='retention-preview'){if(args.length!==1)throw new Error('OPS_COMMAND_INVALID');output(await previewRetention(handle.pool,env('V2_OPS_ACTOR_ID'),new Date(args[0]!),key('V2_OPS_CONFIRMATION_KEY')));return;}
  if(command==='retention-apply'){if(args.length!==3||args[2]!=='CONFIRM_EXACT_RETENTION_SNAPSHOT')throw new Error('OPS_COMMAND_INVALID');output(await applyRetention(handle.pool,env('V2_OPS_ACTOR_ID'),{id:args[0]!,snapshot:args[1]!,confirmed:true},key('V2_OPS_CONFIRMATION_KEY')));return;}
  const backup=()=>runScheduledOperation(handle.db,'BACKUP',new Date(),async()=>{const value=await createBackup(common);return{artifactId:value.id,metadata:{...value}};});
  if(command==='backup-now'){if(args.length)throw new Error('OPS_COMMAND_INVALID');const value=await createBackup(common);await handle.db.insertInto('audit_event').values({actor_id:null,action:'operations.backup.created',entity_type:'backup',entity_id:value.id,before_after:{...value},request_id:value.id}).execute();output(value);return;}
  if(command==='backup'){if(args.length)throw new Error('OPS_COMMAND_INVALID');const result=await backup();output(result);if(result.state==='FAILED')process.exitCode=1;return;}
  if(command==='restore-drill'){
   if(args.length)throw new Error('OPS_COMMAND_INVALID');const latest=await handle.db.selectFrom('operational_run').selectAll().where('kind','=','BACKUP').where('state','=','SUCCEEDED').orderBy('finished_at','desc').limit(1).executeTakeFirst();
   const metadata=latest?.metadata;if(!latest?.artifact_id||!metadata||typeof metadata!=='object'||Array.isArray(metadata)||typeof metadata['archiveSha']!=='string')throw new Error('BACKUP_REQUIRED');
   const result=await runScheduledOperation(handle.db,'RESTORE',new Date(),async()=>{const restored=await restoreBackup({...common,connectionString:env('V2_RESTORE_DATABASE_URL'),purpose:'uat',markerToken:env('V2_RESTORE_ENVIRONMENT_MARKER'),backupId:latest.artifact_id!,expectedArchiveSha:metadata['archiveSha'] as string,expectedSourceMarkerToken:configuration.markerToken});return{artifactId:restored.backupId,metadata:{...restored}};});output(result);if(result.state==='FAILED')process.exitCode=1;return;
  }
  throw new Error('OPS_COMMAND_INVALID');
 }finally{await handle.destroy();}
}
try{await main();}catch(error){const message=error instanceof Error?error.message:'';const code=/^[A-Z][A-Z0-9_]{2,79}$/u.test(message)?message:'OPS_FAILED';output({code});process.exitCode=1;}
