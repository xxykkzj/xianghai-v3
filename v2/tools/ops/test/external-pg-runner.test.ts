import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it,vi } from 'vitest';
import { externalPostgresRunner } from './external-pg-runner.js';

vi.mock('node:child_process', { spy: true });

it('OPS-03 external PostgreSQL requires explicit executable paths and matching client major versions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hms-pg-version-'));
 try{
  const dump=join(dir,'dump'),restore=join(dir,'restore'),old=join(dir,'old');
  const versions = new Map<string, string>();
  for (const [file, tool, major] of [[dump, 'pg_dump', 17], [restore, 'pg_restore', 17], [old, 'pg_restore', 16]] as const) {
   const version = `${tool} (PostgreSQL) ${major}.5\n`;
   await writeFile(file, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(version)});\n`, { mode: 0o700 });
   versions.set(realpathSync(file), version);
  }
  // Windows execFileSync cannot launch the POSIX shebang fixtures.
  if (process.platform === 'win32') {
   vi.mocked(execFileSync).mockImplementation((file, args) => {
    expect(args).toEqual(['--version']);
    return versions.get(file) ?? '';
   });
  }
  expect(()=>externalPostgresRunner(17,{})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(()=>externalPostgresRunner(17,{V2_TEST_PG_DUMP:'pg_dump',V2_TEST_PG_RESTORE:restore})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(()=>externalPostgresRunner(17,{V2_TEST_PG_DUMP:dump,V2_TEST_PG_RESTORE:old})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(()=>externalPostgresRunner(16,{V2_TEST_PG_DUMP:dump,V2_TEST_PG_RESTORE:restore})).toThrow('EXTERNAL_POSTGRES_TOOLS_REQUIRED');
  expect(typeof externalPostgresRunner(17,{V2_TEST_PG_DUMP:dump,V2_TEST_PG_RESTORE:restore})).toBe('function');
 }finally{vi.mocked(execFileSync).mockReset();await rm(dir,{recursive:true,force:true});}
});
