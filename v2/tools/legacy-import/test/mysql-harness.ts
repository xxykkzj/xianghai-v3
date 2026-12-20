import {createHash} from 'node:crypto';
import {createConnection,type Connection,type RowDataPacket} from 'mysql2/promise';
export interface HarnessEnvironment {V2_TEST_DATABASE_URL?:string|undefined;V2_TEST_MYSQL_ADMIN_URL?:string|undefined;V2_TEST_MYSQL_READER_URL?:string|undefined}
export interface MysqlObject {name:string;type:string}
type Options={mode:'container'}|{mode:'external';writer:URL;reader:URL;database:string};
function target(value:string):URL{
 try{const url=new URL(value),database=decodeURIComponent(url.pathname.slice(1));if(url.protocol!=='mysql:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!/^hms_legacy_test_[a-z0-9_]+$/.test(database)||url.search||url.hash||!url.username||!url.password)throw 0;return url;}
 catch{throw new Error('MYSQL_TEST_TARGET_REJECTED');}
}
export function inspectHarnessOptions(environment:HarnessEnvironment):Options{
 const {V2_TEST_MYSQL_ADMIN_URL:admin,V2_TEST_MYSQL_READER_URL:reader}=environment;
 if(admin===undefined&&reader===undefined&&environment.V2_TEST_DATABASE_URL===undefined)return {mode:'container'};
 if(!admin||!reader)throw new Error('MYSQL_TEST_CONFIGURATION_REQUIRED');
 const writerUrl=target(admin),readerUrl=target(reader);
 if(writerUrl.hostname!==readerUrl.hostname||(writerUrl.port||'3306')!==(readerUrl.port||'3306')||writerUrl.pathname!==readerUrl.pathname||decodeURIComponent(writerUrl.username)===decodeURIComponent(readerUrl.username))throw new Error('MYSQL_TEST_TARGET_REJECTED');
 return {mode:'external',writer:writerUrl,reader:readerUrl,database:decodeURIComponent(writerUrl.pathname.slice(1))};
}
export function assertOwnedObjects(objects:readonly MysqlObject[],owned:ReadonlyMap<string,'BASE TABLE'|'VIEW'>,extraObjects:number):void{
 if(extraObjects!==0||objects.length!==owned.size||objects.some(object=>owned.get(object.name)!==object.type))throw new Error('MYSQL_TEST_OBJECT_OWNERSHIP_CHANGED');
}
const objectName=(name:string)=>{if(!/^[a-z][a-z0-9_]{0,63}$/.test(name))throw new Error('MYSQL_TEST_OBJECT_NAME_REJECTED');return '`'+name+'`';};
async function objects(connection:Connection,database:string){
 const [tables]=await connection.query<RowDataPacket[]>('SELECT TABLE_NAME AS name,TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME',[database]);
 const [extra]=await connection.query<RowDataPacket[]>('SELECT (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=?)+(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=?)+(SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=?) AS n',[database,database,database]);
 return {tables:tables.map(row=>({name:String(row['name']),type:String(row['type'])})),extra:Number(extra[0]?.['n'])};
}
/** Only synthetic test setup owns writes. The importer always receives the separately verified read-only account. */
export async function openMysqlHarness(environment:HarnessEnvironment=process.env){
 const options=inspectHarnessOptions(environment);let stopContainer:(()=>Promise<void>)|undefined;
 let writerUrl:URL,readerUrl:URL;
 if(options.mode==='container'){
  const {MySqlContainer}=await import('@testcontainers/mysql');
  const container=await new MySqlContainer('mysql:8.4.8').withDatabase('hms_legacy_test_bootstrap').withUsername('fixture').withUserPassword('synthetic-mysql-fixture').withRootPassword('synthetic-mysql-root').start();
  stopContainer=async()=>{await container.stop();};writerUrl=new URL(container.getConnectionUri(true));readerUrl=new URL(writerUrl);readerUrl.username='migration_reader';readerUrl.password='synthetic-read-only';
 }else{writerUrl=options.writer;readerUrl=options.reader;}
 const database=decodeURIComponent(writerUrl.pathname.slice(1)),lock='hms-legacy-test-'+createHash('sha256').update(database).digest('hex').slice(0,40);
 let admin:Connection|undefined,locked=false,closed=false;const owned=new Map<string,'BASE TABLE'|'VIEW'>();
 try{
  admin=await createConnection(writerUrl.toString());const writer=admin;
  const [actual]=await writer.query<RowDataPacket[]>('SELECT DATABASE() AS name');if(actual[0]?.['name']!==database)throw new Error('MYSQL_TEST_TARGET_REJECTED');
  const [locks]=await writer.query<RowDataPacket[]>('SELECT GET_LOCK(?,0) AS acquired',[lock]);if(Number(locks[0]?.['acquired'])!==1)throw new Error('MYSQL_TEST_RUN_ACTIVE');locked=true;
  const initial=await objects(writer,database);assertOwnedObjects(initial.tables,owned,initial.extra);
  if(options.mode==='container'){await writer.query("CREATE USER 'migration_reader'@'%' IDENTIFIED BY 'synthetic-read-only'");await writer.query(`GRANT SELECT ON ${objectName(database)}.* TO 'migration_reader'@'%'`);}
  const reader=await createConnection(readerUrl.toString());
  try{
   const [actualReader]=await reader.query<RowDataPacket[]>('SELECT DATABASE() AS name');if(actualReader[0]?.['name']!==database)throw new Error('MYSQL_TEST_TARGET_REJECTED');
   const [grants]=await reader.query<RowDataPacket[]>('SHOW GRANTS FOR CURRENT_USER()');if(!grants.length||grants.some(row=>Object.values(row).some((value:unknown)=>typeof value!=='string'||!/^GRANT (USAGE|SELECT) ON /i.test(value)||/WITH GRANT OPTION| WITH ADMIN OPTION/i.test(value))))throw new Error('MYSQL_TEST_READER_NOT_READ_ONLY');
  }finally{await reader.end();}
  const assertOwned=async()=>{const current=await objects(writer,database);assertOwnedObjects(current.tables,owned,current.extra);};
  const resetFixture=async()=>{
   await assertOwned();
   // Never DROP DATABASE/USER, TRUNCATE, or scan-and-clear unknown objects. Only this process's successful creates qualify.
   const entries=[...owned].sort((a,b)=>Number(b[1]==='VIEW')-Number(a[1]==='VIEW'));
   for(const [name,type]of entries){await writer.query(`DROP ${type==='VIEW'?'VIEW':'TABLE'} ${objectName(name)}`);owned.delete(name);}
   await assertOwned();
  };
  return {admin:writer,database,readerUrl:readerUrl.toString(),writerUrl:writerUrl.toString(),mode:options.mode,resetFixture,
   createTable:async(name:string,definition:string)=>{await assertOwned();if(owned.has(name))throw new Error('MYSQL_TEST_OBJECT_EXISTS');await writer.query(`CREATE TABLE ${objectName(name)} (${definition}) ENGINE=InnoDB`);owned.set(name,'BASE TABLE');},
   createView:async(name:string,select:string)=>{await assertOwned();if(owned.has(name))throw new Error('MYSQL_TEST_OBJECT_EXISTS');await writer.query(`CREATE VIEW ${objectName(name)} AS ${select}`);owned.set(name,'VIEW');},
   close:async()=>{if(closed)return;closed=true;try{await resetFixture();}finally{try{await writer.query('SELECT RELEASE_LOCK(?)',[lock]);}finally{try{await writer.end();}finally{await stopContainer?.();}}}},
  };
 }catch(error:unknown){try{if(locked)await admin?.query('SELECT RELEASE_LOCK(?)',[lock]);}finally{try{await admin?.end();}finally{await stopContainer?.();}}if(error instanceof Error&&error.message.startsWith('MYSQL_TEST_'))throw error;throw new Error('MYSQL_TEST_SETUP_FAILED');}
}
