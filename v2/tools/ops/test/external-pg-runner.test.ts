import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import { externalPostgresRunner } from './external-pg-runner.js';
it('OPS-03 external PostgreSQL requires explicit executable paths and matching client major versions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hms-pg-version-'));
 try{
  const dump=join(dir,'dump'),restore=join(dir,'restore'),old=join(dir,'old');
  for(const [file,tool,major] of [[dump,'pg_dump',17],[restore,'pg_restore',17],[old,'pg_restore',16]] as const)await writeFile(file,`#!${process.execPath}\nprocess.stdout.write('${tool} (PostgreSQL) ${major}.5\\n');\n`,{mode:0o700});
  expect(()=>externalPostgresRunner(17,{})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(()=>externalPostgresRunner(17,{V2_TEST_PG_DUMP:'pg_dump',V2_TEST_PG_RESTORE:restore})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(()=>externalPostgresRunner(17,{V2_TEST_PG_DUMP:dump,V2_TEST_PG_RESTORE:old})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(()=>externalPostgresRunner(16,{V2_TEST_PG_DUMP:dump,V2_TEST_PG_RESTORE:restore})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(typeof externalPostgresRunner(17,{V2_TEST_PG_DUMP:dump,V2_TEST_PG_RESTORE:restore})).toBe('function');
 }finally{await rm(dir,{recursive:true,force:true});}
});
