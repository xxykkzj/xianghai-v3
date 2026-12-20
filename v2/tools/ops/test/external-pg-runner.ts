import { execFileSync } from 'node:child_process';
import { accessSync,constants,realpathSync,statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createNativePgRunner,type PgRunner } from '../src/backup.js';
/** External CI uses installed clients, not Docker discovery. Paths and majors are
 * explicit so a PATH-selected client cannot silently produce a different format. */
export function externalPostgresRunner(serverMajor:number,environment:NodeJS.ProcessEnv=process.env):PgRunner{
 try{
  if(!Number.isInteger(serverMajor)||serverMajor<16)throw new Error();
  const paths:Record<'pg_dump'|'pg_restore',string>={pg_dump:'',pg_restore:''};
  for(const [tool,variable] of [['pg_dump','V2_TEST_PG_DUMP'],['pg_restore','V2_TEST_PG_RESTORE']] as const){
   const value=environment[variable];if(!value||!isAbsolute(value))throw new Error();
   const path=realpathSync(value);if(!statSync(path).isFile())throw new Error();accessSync(path,constants.X_OK);
   const output=execFileSync(path,['--version'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']});
   const version=new RegExp('^'+tool+' \\(PostgreSQL\\) (\\d+)\\.\\d+\\b','u').exec(output);
   if(Number(version?.[1])!==serverMajor)throw new Error();paths[tool]=path;
  }
  return createNativePgRunner(paths);
 }catch{throw new Error('EXTERNAL_POSTGRES_TOOLS_REQUIRED: matching PostgreSQL client majors and explicit absolute paths are required');}
}
