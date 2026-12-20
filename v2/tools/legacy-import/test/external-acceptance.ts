import {randomUUID} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {createWriteStream} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {MySqlContainer,type StartedMySqlContainer} from '@testcontainers/mysql';
import {PostgreSqlContainer,type StartedPostgreSqlContainer} from '@testcontainers/postgresql';
import {createConnection,type Connection,type RowDataPacket} from 'mysql2/promise';
import {createDatabase} from '@hms/db';
let mysql:StartedMySqlContainer|undefined,postgres:StartedPostgreSqlContainer|undefined,admin:Connection|undefined,pg:ReturnType<typeof createDatabase>|undefined;
const directory=new URL('../../../.runtime/m10-legacy/',import.meta.url);await mkdir(directory,{recursive:true});
const output=createWriteStream(new URL('external-path.log',directory),{mode:0o600});
let child:ChildProcess|undefined,interrupted=false;
const stopChild=(signal:NodeJS.Signals)=>{if(child?.pid&&child.exitCode===null&&child.signalCode===null)try{process.kill(process.platform==='win32'?child.pid:-child.pid,signal);}catch{/* Already exited; only this runner's process group is addressed. */}};
const interrupt=()=>{interrupted=true;stopChild('SIGTERM');};process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
const checkpoint=()=>{if(interrupted)throw new Error('EXTERNAL_ACCEPTANCE_INTERRUPTED');};
const result:{childExit:number|null;mysqlEmpty:boolean;restorePreserved:boolean;cleanupFailed:boolean;mysqlVersion?:string;failure?:string}={childExit:null,mysqlEmpty:false,restorePreserved:false,cleanupFailed:false};
try{
 // This outer fixture owner needs Docker; the actual integration child is given explicit external services.
 mysql=await new MySqlContainer('mysql:8.0.46').withDatabase('hms_legacy_test_external').withUsername('fixture').withUserPassword('synthetic-mysql-fixture').withRootPassword('synthetic-mysql-root').start();
 checkpoint();admin=await createConnection(mysql.getConnectionUri(true));await admin.query("CREATE USER 'migration_reader'@'%' IDENTIFIED BY 'synthetic-read-only'");await admin.query("GRANT SELECT ON hms_legacy_test_external.* TO 'migration_reader'@'%'");
 const [version]=await admin.query<RowDataPacket[]>('SELECT VERSION() AS version');const observed=version[0]?.['version'];if(typeof observed!=='string'||!/^\d+\.\d+\.\d+[A-Za-z0-9._+-]*$/.test(observed))throw new Error('MYSQL_VERSION_INVALID');result.mysqlVersion=observed;
 postgres=await new PostgreSqlContainer('postgres:16.13-alpine').withDatabase(`hms_test_external_${randomUUID().replaceAll('-','')}`).start();pg=createDatabase(postgres.getConnectionUri());
 checkpoint();const restoreName=`hms_test_restore_${randomUUID().replaceAll('-','')}`;await pg.pool.query(`CREATE DATABASE ${restoreName}`);
 const writer=mysql.getConnectionUri(true),reader=new URL(writer);reader.username='migration_reader';reader.password='synthetic-read-only';const restore=new URL(postgres.getConnectionUri());restore.pathname='/'+restoreName;
 checkpoint();child=spawn('pnpm',['exec','vitest','run','--project','integration','tools/legacy-import/test/integration/migration.test.ts'],{cwd:fileURLToPath(new URL('../../../',import.meta.url)),env:{...process.env,V2_TEST_DATABASE_URL:postgres.getConnectionUri(),V2_TEST_MYSQL_ADMIN_URL:writer,V2_TEST_MYSQL_READER_URL:reader.toString(),V2_TEST_LEGACY_RESTORE_DATABASE_URL:restore.toString(),DOCKER_HOST:'tcp://127.0.0.1:1'},detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});child.stdout?.pipe(output,{end:false});child.stderr?.pipe(output,{end:false});
 const [code]=await once(child,'exit');result.childExit=typeof code==='number'?code:1;
 const [left]=await admin.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()');result.mysqlEmpty=Number(left[0]?.['n'])===0;
 result.restorePreserved=(await pg.pool.query('SELECT datname FROM pg_database WHERE datname=$1',[restoreName])).rowCount===1;
 if(result.childExit!==0||!result.mysqlEmpty||!result.restorePreserved)process.exitCode=1;
}catch{result.failure=interrupted?'EXTERNAL_ACCEPTANCE_INTERRUPTED':'EXTERNAL_ACCEPTANCE_FAILED';process.exitCode=interrupted?130:1;}
finally{
 if(child?.pid&&child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');stopChild('SIGTERM');const force=setTimeout(()=>stopChild('SIGKILL'),5000);try{await exited;}catch{result.cleanupFailed=true;}finally{clearTimeout(force);}}
 process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);
 try{await admin?.end();}catch{result.cleanupFailed=true;}try{await pg?.destroy();}catch{result.cleanupFailed=true;}
 try{await mysql?.stop();}catch{result.cleanupFailed=true;}try{await postgres?.stop();}catch{result.cleanupFailed=true;}
 if(result.cleanupFailed)process.exitCode=1;const flushed=once(output,'finish');output.end();await flushed;await writeFile(new URL('external-path-result.json',directory),JSON.stringify(result,null,2)+'\n',{mode:0o600});console.info(JSON.stringify(result));
}
