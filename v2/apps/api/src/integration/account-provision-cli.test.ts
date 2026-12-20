import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ownedTestDatabase } from './owned-test-database.js';
import { hashUatPassword } from '../uat-password-config.js';

it('private provisioning CLI validates source migrations, file mode, symlink and UAT purpose; no credentials in output',async()=>{
  const database=await ownedTestDatabase('account_cli'),directory=await mkdtemp(join(tmpdir(),'hms-account-cli-'));
  const path=join(directory,'synthetic.json'),alias=join(directory,'alias.json');
  const invoke=(operation:string,setup=path,purpose='test')=>new Promise<{status:number;stdout:string;stderr:string}>(resolve=>{
    execFile(process.execPath,['--import','tsx',fileURLToPath(new URL('../account-provision-cli.ts',import.meta.url)),operation],{
      cwd:fileURLToPath(new URL('../../../../',import.meta.url)),timeout:15_000,
      env:{...process.env,DATABASE_URL:database.connectionString,V2_DATABASE_PURPOSE:purpose,V2_ENVIRONMENT_MARKER:'synthetic-cli-test-marker-021-only',V2_UAT_MARKER:undefined,V2_ACCOUNT_SETUP_FILE:setup,V2_MIGRATIONS_DIR:undefined},
    },(error,stdout,stderr)=>resolve({status:error?1:0,stdout,stderr}));
  });
  const refused=(code?:string)=>({status:1,stdout:'',stderr:`ACCOUNT_PROVISION_FAILED${code?' '+code:''}\n`});
  try{
    await writeFile(path,JSON.stringify({username:'synthetic-cli-admin',password:'Synthetic-private-cli-021',name:'合成工具管理员',roles:['ADMIN']}),{mode:0o600});
    await chmod(path,0o644);expect(await invoke('bootstrap')).toEqual(refused('ACCOUNT_PROVISION_FILE'));
    await chmod(path,0o600);await symlink(path,alias);expect(await invoke('bootstrap',alias)).toEqual(refused('ACCOUNT_PROVISION_FILE'));
    expect(await invoke('bootstrap')).toEqual({status:0,stdout:'ACCOUNT_PROVISION_COMPLETE\n',stderr:''});
    expect(await invoke('bootstrap')).toEqual(refused('ACCOUNT_BOOTSTRAP_ALREADY_COMPLETE'));
    const id=randomUUID(),credential=await hashUatPassword('Synthetic-private-cli-import-021');
    await database.db.insertInto('staff').values({id,name:'合成工具导入师兄'}).execute();
    await database.db.insertInto('staff_role').values({staff_id:id,role:'HOUSEKEEPING'}).execute();
    await writeFile(path,JSON.stringify({version:1,accounts:[{username:'synthetic-cli-import',staffId:id,...credential,expiresAt:'2099-01-01T00:00:00Z'}]}));
    expect(await invoke('import-uat',path,'production')).toEqual(refused('ACCOUNT_IMPORT_UAT_ONLY'));
    expect(await invoke('import-uat')).toEqual({status:0,stdout:'ACCOUNT_PROVISION_COMPLETE\n',stderr:''});
    expect(await database.db.selectFrom('staff_role').select('role').where('staff_id','=',id).execute()).toEqual([{role:'HOUSEKEEPING'}]);
    expect(await invoke('import-uat')).toEqual(refused('ACCOUNT_IMPORT_CONFLICT'));
    await writeFile(path,'{"password":"Synthetic-private-malformed-value"');
    expect(await invoke('bootstrap')).toEqual(refused());
  }finally{await rm(directory,{recursive:true,force:true});await database.close();}
},30_000);
