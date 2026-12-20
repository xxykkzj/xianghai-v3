import {createHash,randomUUID} from 'node:crypto';
import {openMysqlHarness} from '../mysql-harness.js';
import {prepareRestoreTarget} from '../restore-target.js';
import {integrationPersonalDataConfig} from '../../../../apps/api/src/integration/personal-data-test-config.js';
import {createConnection,type Connection,type RowDataPacket} from 'mysql2/promise';
import {afterAll,beforeAll,describe,it,expect,inject} from 'vitest';
import {createDingTalkIdentitySimulator} from '@hms/simulators';
import {createApplication} from '../../../../apps/api/src/application.js';
import {DingTalkChallengeResponseSchema,DingTalkExchangeResponseSchema} from '@hms/contracts';
import {createDatabase} from '@hms/db';
import {createIdentityVault,type EncryptedIdentity} from '@hms/domain/server';
import {applyPlan,reconcilePlan,lookupActiveRoom,type TargetConfig} from '../../src/apply.js';
import {readMysqlSnapshot,sourceColumns} from '../../src/source-mysql.js';
import {buildPlan} from '../../src/plan.js';
import {fingerprint,stableId} from '../../src/fingerprint.js';
import {fixture,key} from '../fixture.js';
import type {SourceSnapshot} from '../../src/model.js';
import {reservationView} from '../../../../apps/api/src/reservation-read.js';
import {ReservationSchema} from '@hms/contracts';
import {readLegacyRoomDemands} from '../../../../apps/api/src/legacy-demands.js';
let mysql:Awaited<ReturnType<typeof openMysqlHarness>>,admin:Connection,db:ReturnType<typeof createDatabase>,config:TargetConfig;
const marker='synthetic-migration-read-only-marker';let sequence=0;
const namespace=()=>`migration_${randomUUID().replaceAll('-','')}`;
beforeAll(async()=>{db=createDatabase(inject('databaseUrl'));config={connectionString:inject('databaseUrl'),purpose:'TEST',markerHash:(await db.db.selectFrom('environment_marker').select('token_hash').executeTakeFirstOrThrow()).token_hash,fingerprintKey:key,identity:integrationPersonalDataConfig()};mysql=await openMysqlHarness();admin=mysql.admin;});
afterAll(async()=>{try{await mysql?.close();}finally{await db?.destroy();}});
async function source(profile:SourceSnapshot['profile']='SINGLE_FK',amend?:(f:ReturnType<typeof fixture>)=>void){
 const f=fixture(profile),suffix=String.fromCharCode(97+sequence++),database=mysql.database;f.snapshot.tables['buildings']![0]!['building_name']+=suffix;f.snapshot.tables['room_types']![0]!['type_name']+=suffix;f.snapshot.tables['guests']![0]!['id_card_number']=`ZZSYNTHETIC${suffix.toUpperCase()}`;f.supplement.identities[0]!.corpId+=suffix;
 amend?.(f);await mysql.resetFixture();await mysql.createTable('legacy_source_marker','purpose varchar(20),token_hash varchar(64)');await admin.query('INSERT INTO legacy_source_marker VALUES(?,?)',['SYNTHETIC',createHash('sha256').update(marker).digest('hex')]);
 for(const [table,rows]of Object.entries(f.snapshot.tables)){const columns=[...new Set([...sourceColumns[table]!,...rows.flatMap(r=>Object.keys(r))])];await mysql.createTable(table,columns.map(c=>`\`${c}\` ${c.endsWith('_id')||c==='id'?'BIGINT UNSIGNED':c==='capacity'||c==='floor_number'?'INT':'TEXT'} NULL`).join(','));for(const row of rows)await admin.query(`INSERT INTO \`${table}\`(${Object.keys(row).map(c=>'`'+c+'`').join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`,Object.values(row));}
 const options={url:mysql.readerUrl,markerToken:marker,fingerprintKey:key};const snapshot=await readMysqlSnapshot(options);f.supplement.snapshotFingerprint=snapshot.fingerprint;return {options,snapshot,supplement:f.supplement,database};
}
describe('[OPS-02] [IAM-01] synthetic read-only MySQL to constrained PostgreSQL',()=>{
 it.each(['SINGLE_FK','MANY_TO_MANY'] as const)('imports %s, encrypts on entry and reconciles each entity without changing source',async profile=>{const f=await source(profile),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);expect(plan.differences).toEqual([]);const before=await readMysqlSnapshot(f.options);const [version]=await admin.query<RowDataPacket[]>('SELECT VERSION() AS version');expect(before.serverVersion).toBe(version[0]?.['version']);expect(before.serverVersion).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+/);const result=await applyPlan(db.pool,plan,config);expect(result.inserted).toBe(plan.entities.length);expect(await reconcilePlan(db.pool,plan,config)).toEqual({checked:plan.entities.length,differences:[]});expect((await readMysqlSnapshot(f.options)).fingerprint).toBe(before.fingerprint);
 const identity=await db.db.selectFrom('person_identity').selectAll().where('person_id','=',stableId(ns,'person','9007199254740993',key)).executeTakeFirstOrThrow();const original=String(f.snapshot.tables['guests']!.find(row=>row['guest_id']==='9007199254740993')!['id_card_number']);expect(JSON.stringify(identity)).not.toContain(original);expect(createIdentityVault(config.identity).decrypt(identity.number_encrypted as unknown as EncryptedIdentity,{personId:identity.person_id,documentType:identity.doc_type})).toBe(original);
 const dto=ReservationSchema.parse((await reservationView(db.db,stableId(ns,'reservation','2',key))).reservation);expect(dto.migrationRoomDemands).toMatchObject([{roomCount:1,gender:'MALE'}]);expect(dto.stays).toEqual([]);const demands=await readLegacyRoomDemands(db.db,stableId(ns,'reservation','2',key));expect(demands).toMatchObject([{roomCount:1,gender:'MALE',state:'UNALLOCATED',during:{from:'2030-02-01',to:'2030-02-03'}}]);expect(await db.db.selectFrom('room_stay').select('id').where('reservation_id','=',stableId(ns,'reservation','2',key)).execute()).toHaveLength(0);
 const again=await applyPlan(db.pool,plan,config);expect(again).toMatchObject({inserted:0,reused:plan.entities.length});const ledgers=await db.pool.query('SELECT row_to_json(t) v FROM legacy_import_map t WHERE namespace=$1',[ns]);expect(JSON.stringify(ledgers.rows)).not.toContain(original);
 });
 it('rejects a write-capable source account and a wrong marker before business reads',async()=>{const f=await source();await expect(readMysqlSnapshot({...f.options,url:mysql.writerUrl})).rejects.toThrow('SOURCE_NOT_READ_ONLY');await expect(readMysqlSnapshot({...f.options,markerToken:'wrong-synthetic-marker-token'})).rejects.toThrow('SOURCE_MARKER_REJECTED');const ro=await createConnection(f.options.url);try{await expect(ro.query('UPDATE guests SET guest_name=?',['changed'])).rejects.toBeDefined();}finally{await ro.end();}});
 it('blocks unknown cards/actual facts with no partial target rows; verified supplement permits rerun',async()=>{const f=await source(),ns=namespace(),verified=structuredClone(f.supplement);f.supplement.items[0]!.cards={state:'UNKNOWN',reasonCode:'NOT_VERIFIED'};const bad=buildPlan(f.snapshot,f.supplement,ns,key);await expect(applyPlan(db.pool,bad,config)).rejects.toThrow('MIGRATION_BLOCKED');expect((await db.pool.query('SELECT id FROM legacy_import_run WHERE namespace=$1',[ns])).rows).toHaveLength(0);await applyPlan(db.pool,buildPlan(f.snapshot,verified,ns,key),config);});
 it('rolls business and mappings back after an interrupted unit, then resumes without duplicate facts',async()=>{const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);await expect(applyPlan(db.pool,plan,config,{afterEntity:async e=>{if(e.kind==='person_identity')throw new Error('synthetic interruption');}})).rejects.toThrow('TARGET_CONSTRAINT_OR_APPLY_FAILED');expect((await db.pool.query('SELECT * FROM legacy_import_map WHERE namespace=$1',[ns])).rows).toHaveLength(0);expect(await db.db.selectFrom('staff').select('id').where('id','=',stableId(ns,'staff','1',key)).execute()).toHaveLength(0);expect((await applyPlan(db.pool,plan,config)).inserted).toBe(plan.entities.length);});
 it('recovers committed response loss and concurrent same-snapshot runs with one immutable audit',async()=>{const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);await expect(applyPlan(db.pool,plan,config,{afterCommit:async()=>{throw new Error('synthetic response lost');}})).rejects.toThrow('COMMITTED_RESPONSE_LOST');const results=await Promise.all([applyPlan(db.pool,plan,config),applyPlan(db.pool,plan,config)]);expect(results.every(x=>x.inserted===0)).toBe(true);expect((await db.pool.query("SELECT id FROM audit_event WHERE action='legacy.import.applied' AND entity_id=$1",[results[0]!.runId])).rows).toHaveLength(1);});
 it('rejects target mutation and source drift instead of overwriting known history',async()=>{const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);await applyPlan(db.pool,plan,config);await db.db.updateTable('staff').set({status:'DISABLED'}).where('id','=',stableId(ns,'staff','1',key)).execute();await expect(applyPlan(db.pool,plan,config)).rejects.toThrow('TARGET_DRIFT');expect((await reconcilePlan(db.pool,plan,config)).differences).toEqual([{entity:'staff',sourceKey:'1',code:'TARGET_DRIFT'}]);const changed=structuredClone(plan);changed.entities[0]!.values['name']='合成改名';await expect(applyPlan(db.pool,changed,config)).rejects.toThrow('SOURCE_DRIFT');});
 it('rejects wrong target marker and overlap through real database constraints without disabling them',async()=>{const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);await expect(applyPlan(db.pool,plan,{...config,markerHash:'0'.repeat(64)})).rejects.toThrow('TARGET_MARKER_REJECTED');const original=plan.entities.find(e=>e.kind==='bed_hold')!;plan.entities.push({...structuredClone(original),id:randomUUID(),sourceKey:'conflict',values:{...original.values,id:randomUUID()}});await expect(applyPlan(db.pool,plan,config)).rejects.toThrow('TARGET_CONSTRAINT_OR_APPLY_FAILED');expect((await db.pool.query('SELECT * FROM legacy_import_map WHERE namespace=$1',[ns])).rows).toHaveLength(0);});
 it('keeps missing staff bindings explicit and accepts only reviewed mapping while preserving stable staff and role',async()=>{const f=await source(),ns=namespace(),bindings=structuredClone(f.supplement.identities);f.supplement.identities=[];const plan=buildPlan(f.snapshot,f.supplement,ns,key);expect((await applyPlan(db.pool,plan,config)).state).toBe('NEEDS_REVIEW');f.supplement.identities=bindings;const resolved=await applyPlan(db.pool,buildPlan(f.snapshot,f.supplement,ns,key),config);expect(resolved.inserted).toBe(1);expect((await db.db.selectFrom('dingtalk_identity').select('staff_id').where('corp_id','=',bindings[0]!.corpId).executeTakeFirstOrThrow()).staff_id).toBe(stableId(ns,'staff','1',key));expect(await db.db.selectFrom('staff_role').select('role').where('staff_id','=',stableId(ns,'staff','1',key)).execute()).toEqual([{role:'FRONT_DESK'}]);});

 it('detects deleted source records even when all surviving rows are unchanged',async()=>{const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);await applyPlan(db.pool,plan,config);await admin.query(`DELETE FROM \`${f.database}\`.guests WHERE guest_id=2`);const changed=await readMysqlSnapshot(f.options);f.supplement.snapshotFingerprint=changed.fingerprint;const replacement=buildPlan(changed,f.supplement,ns,key);await expect(applyPlan(db.pool,replacement,config)).rejects.toThrow('SOURCE_DRIFT');expect(await db.db.selectFrom('person').select('id').where('id','=',stableId(ns,'person','2',key)).execute()).toHaveLength(1);});
 it('keeps archived identities and selects only an active room for a reused number',async()=>{const f=await source(),ns=namespace();f.snapshot.tables['rooms']!.push({...f.snapshot.tables['rooms']![0]!,room_id:'9',del_flag:'9'});f.snapshot.fingerprint=fingerprint(key,f.snapshot.tables);f.supplement.snapshotFingerprint=f.snapshot.fingerprint;const plan=buildPlan(f.snapshot,f.supplement,ns,key);await applyPlan(db.pool,plan,config);const tx=await db.pool.connect();try{expect(await lookupActiveRoom(tx,stableId(ns,'building','1',key),'合成甲')).toBe(stableId(ns,'room','1',key));}finally{tx.release();}expect((await db.db.selectFrom('room').select('archived_at').where('id','=',stableId(ns,'room','9',key)).executeTakeFirstOrThrow()).archived_at).not.toBeNull();});
});


describe('[OPS-02] verified operational migration facts',()=>{
 it('preserves real per-card identity, actual arrival, unfinished cleaning and blacklist without creating unknown tasks',async()=>{
  const f=await source('MANY_TO_MANY',f=>{
   f.snapshot.tables['rooms']!.push({...f.snapshot.tables['rooms']![0]!,room_id:'2',room_number:'合成乙'});
   f.snapshot.tables['tasks']=[{id:'1',room_id:'2',type:'CLEANING',status:'PROCESSING',assignee:null,description:'合成待清扫',del_flag:'0'}];
   f.snapshot.tables['blacklist']=[{blacklist_id:'1',name:'合成黑名单',dharma_name:null,id_card:null,phone:null,remark:'合成核对事项',del_flag:'0'}];
   f.snapshot.tables['teams']=[{team_id:'1',team_name:'合成未来团队',category:'PILGRIMAGE',lead_contact_name:'合成领队',lead_contact_phone:null,del_flag:'0'}];f.snapshot.tables['bookings']![1]!['team_id']='1';f.supplement.bookingModes['2']='ROOM_BLOCK';f.supplement.bookingSources['2']='TEAM';
   f.supplement.items[0]!.cards={state:'KNOWN',values:[{printedCardNumber:'NO.987654',chipSerial:null,validFrom:'2030-01-01T09:00:00Z',validUntil:'2030-01-04T04:00:00Z',issuedAt:'2030-01-01T10:00:00Z',source:'MANUAL',issueKind:'COPY',state:'LOST',issuedBy:'1'}]};
  });const ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);expect(plan.differences).toEqual([]);await applyPlan(db.pool,plan,config);expect((await reconcilePlan(db.pool,plan,config)).differences).toEqual([]);
  expect(await db.db.selectFrom('room_stay').select(['status','actual_check_in_at']).where('id','=',stableId(ns,'room_stay','1',key)).executeTakeFirstOrThrow()).toEqual({status:'IN_HOUSE',actual_check_in_at:new Date('2030-01-01T10:00:00Z')});
  expect(await db.db.selectFrom('key_card').select(['printed_card_number','state','issue_kind','room_stay_id']).where('id','=',stableId(ns,'key_card','1:0',key)).executeTakeFirstOrThrow()).toEqual({printed_card_number:'NO.987654',state:'LOST',issue_kind:'COPY',room_stay_id:stableId(ns,'room_stay','1',key)});
  expect(await db.db.selectFrom('task').select(['status','room_id']).where('id','=',stableId(ns,'task','1',key)).executeTakeFirstOrThrow()).toEqual({status:'IN_PROGRESS',room_id:stableId(ns,'room','2',key)});
  expect(await db.db.selectFrom('blacklist_entry').select('reason').where('id','=',stableId(ns,'blacklist_entry','1',key)).executeTakeFirstOrThrow()).toEqual({reason:'合成核对事项'});
  expect(await db.db.selectFrom('team').select('name').where('reservation_id','=',stableId(ns,'reservation','2',key)).executeTakeFirstOrThrow()).toEqual({name:'合成未来团队'});
 });
 it('[IAM-01] first simulated DingTalk login keeps migrated staff UUID and roles; disabled staff is never replaced',async()=>{
  const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);await applyPlan(db.pool,plan,config);const binding=f.supplement.identities[0]!,simulator=createDingTalkIdentitySimulator(),scopeId='synthetic-migration-login',origin='http://127.0.0.1:5173';const app=await createApplication({origin,secureCookies:false,connectionString:inject('databaseUrl'),dingtalk:{scopeId,corpId:binding.corpId,clientId:'synthetic-client',environment:'SYNTHETIC',fingerprintKey:Buffer.alloc(32,74),provider:simulator.provider}});
  const login=async()=>{const challenge=await app.app.inject({method:'POST',url:'/api/auth/dingtalk/challenges',headers:{origin,'idempotency-key':randomUUID()},payload:{flow:'H5_SILENT'}});expect(challenge.statusCode).toBe(201);const c=DingTalkChallengeResponseSchema.parse(challenge.json()).challenge,code=simulator.issue(scopeId,'H5_SILENT',{corpId:binding.corpId,userId:binding.userId,displayName:'合成登录姓名'}).code;return app.app.inject({method:'POST',url:'/api/auth/dingtalk/exchange',headers:{origin,cookie:challenge.cookies.map(c=>c.name+'='+c.value).join('; '),'idempotency-key':randomUUID()},payload:{challengeId:c.id,state:c.state,code}});};
  try{const response=await login();expect(response.statusCode).toBe(201);const result=DingTalkExchangeResponseSchema.parse(response.json());expect(result.state).toBe('AUTHENTICATED');if(result.state!=='AUTHENTICATED')throw new Error('EXPECTED_AUTHENTICATED');expect(result.session.staff.id).toBe(stableId(ns,'staff','1',key));expect(result.session.roles).toEqual(['FRONT_DESK']);await db.db.updateTable('staff').set({status:'DISABLED'}).where('id','=',result.session.staff.id).execute();expect((await login()).statusCode).toBe(403);expect(await db.db.selectFrom('dingtalk_identity').select('id').where('corp_id','=',binding.corpId).execute()).toHaveLength(1);}finally{await app.close();}
 });
});


describe('[OPS-02] [OPS-05] restore and remaining source boundaries',()=>{
 it('serializes two first imports and restores stable IDs into an independently marked empty target',async()=>{
  const f=await source(),ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);const results=await Promise.all([applyPlan(db.pool,plan,config),applyPlan(db.pool,plan,config)]);expect(results.map(r=>r.inserted).sort((a,b)=>a-b)).toEqual([0,plan.entities.length]);
  const restored=await prepareRestoreTarget(db.pool,inject('databaseUrl'),process.env['V2_TEST_LEGACY_RESTORE_DATABASE_URL'],marker);
  try{const options={...config,connectionString:restored.connectionString,markerHash:restored.markerHash};await applyPlan(restored.pool,plan,options);expect(await reconcilePlan(restored.pool,plan,options)).toEqual({checked:plan.entities.length,differences:[]});const ids=await restored.pool.query<{target_id:string}>('SELECT target_id FROM legacy_import_map WHERE namespace=$1 ORDER BY target_id',[ns]);expect(ids.rows.map(r=>r.target_id)).toEqual(plan.entities.map(e=>e.id).sort());}finally{await restored.close();}
 });
 it('keeps run, mapping and difference ledgers immutable for UPDATE, DELETE and TRUNCATE',async()=>{
  const f=await source(),ns=namespace();f.supplement.identities=[];
  const plan=buildPlan(f.snapshot,f.supplement,ns,key),result=await applyPlan(db.pool,plan,config);
  expect(result.state).toBe('NEEDS_REVIEW');
  const snapshot=async()=>({
   run:(await db.pool.query('SELECT * FROM legacy_import_run WHERE id=$1',[result.runId])).rows,
   map:(await db.pool.query('SELECT * FROM legacy_import_map WHERE run_id=$1 ORDER BY entity,source_key',[result.runId])).rows,
   difference:(await db.pool.query('SELECT * FROM legacy_import_difference WHERE run_id=$1 ORDER BY entity,source_key,code',[result.runId])).rows,
  });
  const before=await snapshot();expect(before.run).toHaveLength(1);expect(before.map.length).toBeGreaterThan(0);expect(before.difference.length).toBeGreaterThan(0);
  const guards=[
   {table:'legacy_import_run',column:'state',key:'id'},
   {table:'legacy_import_map',column:'source_fingerprint',key:'run_id'},
   {table:'legacy_import_difference',column:'code',key:'run_id'},
  ] as const;
  const client=await db.pool.connect();
  try{
   for(const guard of guards){
    const statements=[
     {sql:`UPDATE ${guard.table} SET ${guard.column}=${guard.column} WHERE ${guard.key}=$1`,values:[result.runId]},
     {sql:`DELETE FROM ${guard.table} WHERE ${guard.key}=$1`,values:[result.runId]},
     // CASCADE reaches the append-only trigger instead of stopping at the run foreign keys.
     {sql:`TRUNCATE ${guard.table} CASCADE`,values:[]},
    ];
    for(const statement of statements){
     await client.query('BEGIN');
     try{await expect(client.query(statement.sql,statement.values)).rejects.toMatchObject({code:'23514',message:expect.stringContaining('LEGACY_IMPORT_HISTORY_IMMUTABLE')});}
     finally{await client.query('ROLLBACK');}
    }
   }
  }finally{client.release();}
  // Every attempted mutation has its own rollback, even if a guard unexpectedly disappears.
  expect(await snapshot()).toEqual(before);
 });
 it('refuses oversized row sets and unknown views instead of reading a partial source as complete',async()=>{const f=await source();await expect(readMysqlSnapshot({...f.options,maxRowsPerTable:1})).rejects.toThrow('SOURCE_TOO_LARGE');await mysql.createView('unknown_view','SELECT 1 AS value');await expect(readMysqlSnapshot(f.options)).rejects.toThrow('SOURCE_SCHEMA_UNKNOWN');});
 it('rejects a newly introduced source column without silently omitting its facts',async()=>{
  const f=await source();await admin.query('ALTER TABLE bookings ADD COLUMN unverified_fact TEXT NULL');await admin.query('UPDATE bookings SET unverified_fact=? WHERE booking_id=1',['synthetic-unverified-fact']);await expect(readMysqlSnapshot(f.options)).rejects.toThrow('SOURCE_SCHEMA_UNKNOWN');
 });
 it('[KEY-07] preserves an ended stay pending card and verified departure rather than inventing a current stay',async()=>{
  const f=await source('SINGLE_FK',f=>{f.snapshot.tables['bookings']![0]!['status']='CHECKED_OUT';f.snapshot.tables['bookings']![0]!['end_date']='2030-01-02';f.snapshot.tables['booking_items']![0]!['status']='CHECKED_OUT';f.snapshot.tables['booking_items']![0]!['card_revoke_pending']=1;f.supplement.items[0]!.actual={state:'KNOWN',checkIn:'2030-01-01T10:00:00Z',checkOut:'2030-01-02T00:30:00Z'};f.supplement.items[0]!.cards={state:'KNOWN',values:[{printedCardNumber:'NO.654321',chipSerial:null,validFrom:'2030-01-01T10:00:00Z',validUntil:'2030-01-04T04:00:00Z',issuedAt:'2030-01-01T10:00:00Z',issueKind:'NEW',source:'MANUAL',state:'ISSUED',issuedBy:'1'}]};});
  const ns=namespace(),plan=buildPlan(f.snapshot,f.supplement,ns,key);expect(plan.differences).toEqual([]);await applyPlan(db.pool,plan,config);expect((await reconcilePlan(db.pool,plan,config)).differences).toEqual([]);const stay=await db.db.selectFrom('room_stay').select(['status','active','actual_check_out_at']).where('id','=',stableId(ns,'room_stay','1',key)).executeTakeFirstOrThrow();expect(stay).toEqual({status:'CHECKED_OUT',active:false,actual_check_out_at:new Date('2030-01-02T00:30:00Z')});expect((await db.db.selectFrom('key_card').select('state').where('id','=',stableId(ns,'key_card','1:0',key)).executeTakeFirstOrThrow()).state).toBe('ISSUED');expect((await reservationView(db.db,stableId(ns,'reservation','1',key))).reservation.migrationRoomDemands).toEqual([]);
 });
});
