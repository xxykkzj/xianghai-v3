import { readFile, lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, validateEnvironment, verifyMigrations } from '@hms/db';
import { deploymentDatabaseConfiguration } from './deployment-config.js';
import { importUatAccounts, bootstrapAccount } from './account-provisioning.js';
import { validateUatPasswords } from './uat-password-config.js';
import { accountProvisionFailure } from './account-provision-errors.js';
async function main(){
  const [operation,...extra]=process.argv.slice(2);
  if(!['bootstrap','import-uat'].includes(operation??'')||extra.length)throw new Error('ACCOUNT_PROVISION_ARGUMENTS');
  const config=deploymentDatabaseConfiguration(),path=process.env['V2_ACCOUNT_SETUP_FILE'],url=process.env['DATABASE_URL'];
  if(!path||!isAbsolute(path)||!url)throw new Error('ACCOUNT_PROVISION_CONFIG');
  const info=await lstat(path);
  if(!info.isFile()||info.size>32768||(info.mode&0o077)!==0)throw new Error('ACCOUNT_PROVISION_FILE');
  if(operation==='import-uat'&&config.databasePurpose!=='uat'&&config.databasePurpose!=='test')throw new Error('ACCOUNT_IMPORT_UAT_ONLY');
  const input:unknown=JSON.parse(await readFile(path,'utf8'));
  const database=createDatabase(url);
  try{
    const migrations=process.env['V2_MIGRATIONS_DIR']??fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../../packages/db/migrations/':'./migrations/',import.meta.url));
    await validateEnvironment(database.pool,url,config.databasePurpose,config.markerToken);
    await verifyMigrations(database.pool,migrations);
    if(operation==='bootstrap')await bootstrapAccount(database.db,input);
    else await importUatAccounts(database.db,validateUatPasswords(input,config.databasePurpose)!);
    console.log('ACCOUNT_PROVISION_COMPLETE');
  }finally{await database.destroy();}
}
try{await main();}catch(error){console.error(accountProvisionFailure(error));process.exitCode=1;}
