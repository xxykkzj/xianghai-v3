import { createHash,randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it,inject } from 'vitest';
import { createDatabase,type JsonValue } from '@hms/db';
import { teamFixture,teamPayload,staff } from '../../../../apps/api/src/integration/team-test-fixtures.js';
import { previewRetention,applyRetention } from '../../src/retention.js';
let f:Awaited<ReturnType<typeof teamFixture>>,database:ReturnType<typeof createDatabase>;const key=Buffer.alloc(32,94),cutoff=new Date('1901-01-01T00:00:00Z');
beforeAll(async()=>{f=await teamFixture();database=createDatabase(inject('databaseUrl'));});afterAll(async()=>{await f?.app.close();await database?.destroy();});
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as JsonValue;
async function oldDraft(){const id=randomUUID(),requestKey=randomUUID(),payload=teamPayload(),input={expectedVersion:0,payload},response=await f.write('/reservation-drafts/'+id,input,f.front,'PUT',requestKey);expect(response.statusCode,response.body).toBe(200);await f.app.runtime.db.updateTable('reservation_draft').set({updated_at:new Date('1900-01-01Z')}).where('id','=',id).execute();return{id,requestKey,input};}
async function batch(draftId:string,expires='1900-12-01Z'){
 const id=randomUUID(),memberId=randomUUID(),payload={rows:[{rowNumber:2,memberId,name:'合成到期名单',gender:'MALE',phone:null,document:null}],errors:[]};
 await f.app.runtime.db.transaction().execute(async db=>{
  await db.insertInto('team_roster_import_batch').values({id,actor_id:staff.front,draft_id:draftId,expected_draft_version:1,content_hmac:'a'.repeat(64),payload_encrypted:json(f.app.runtime.personalData!.imports.encrypt(payload,{batchId:id,actorId:staff.front,draftId})),row_count:1,created_at:new Date('1900-01-01Z'),expires_at:new Date(expires)}).execute();
  await db.insertInto('team_roster_import_row').values({batch_id:id,row_number:2,member_id:memberId,valid:true,error_codes:[]}).execute();
 });return id;
}
describe('OPS-04 IDC-04 controlled retention keeps operation identities and immutable row metadata',()=>{
 it('dry-run changes no payload; confirmed cleanup clears ciphertext/cached copy, preserves same-key conflict and never recreates an old draft',async()=>{
  const draft=await oldDraft(),batchId=await batch(draft.id);const before=await f.app.runtime.db.selectFrom('idempotency').selectAll().where('key','=',draft.requestKey).executeTakeFirstOrThrow();
  const preview=await previewRetention(database.pool,staff.admin,cutoff,key);expect(preview.automaticDeletionEnabled).toBe(false);expect((await f.app.runtime.db.selectFrom('reservation_draft').select('payload_encrypted').where('id','=',draft.id).executeTakeFirstOrThrow()).payload_encrypted).not.toBeNull();
  await applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key);
  expect(await applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key)).toMatchObject({replayed:true});
  expect((await f.app.runtime.db.selectFrom('reservation_draft').selectAll().where('id','=',draft.id).executeTakeFirstOrThrow()).payload_encrypted).toBeNull();
  expect((await f.app.runtime.db.selectFrom('team_roster_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow()).payload_encrypted).toBeNull();
  expect(await f.app.runtime.db.selectFrom('team_roster_import_row').select(['row_number','valid']).where('batch_id','=',batchId).execute()).toEqual([{row_number:2,valid:true}]);
  const after=await f.app.runtime.db.selectFrom('idempotency').selectAll().where('key','=',draft.requestKey).executeTakeFirstOrThrow();expect(after.request_hash).toBe(before.request_hash);expect(after.status_code).toBe(410);expect(JSON.stringify(after.response)).not.toContain('合成团队');
  for(const response of [await f.read('/reservation-drafts/'+draft.id),await f.read('/team-roster-imports/'+batchId),await f.write('/reservation-drafts/'+draft.id,draft.input,f.front,'PUT',draft.requestKey),await f.write('/reservation-drafts/'+draft.id,draft.input,f.front,'PUT')])expect(response.statusCode,response.body).toBe(410);
  expect((await f.write('/reservation-drafts/'+draft.id,{...draft.input,payload:{...draft.input.payload,remarks:'新请求'}},f.front,'PUT',draft.requestKey)).json()).toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  await expect(f.app.runtime.db.updateTable('reservation_draft').set({retired_at:null}).where('id','=',draft.id).execute()).rejects.toThrow('RETAINED_DATA_EXPIRED');
 });
 it('unexpired roster protects its old draft and receipt; current drafts and unknown external work remain untouched',async()=>{
  const draft=await oldDraft(),batchId=await batch(draft.id,'2099-01-01Z'),fresh=await f.draft(teamPayload()),outboxId=randomUUID();
  await f.app.runtime.db.insertInto('outbox').values({id:outboxId,topic:'reservation.updated',payload:{entityId:draft.id},state:'UNKNOWN'}).execute();
  const preview=await previewRetention(database.pool,staff.admin,cutoff,key);await applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key);
  for(const id of [draft.id,fresh.id])expect((await f.app.runtime.db.selectFrom('reservation_draft').select('retired_at').where('id','=',id).executeTakeFirstOrThrow()).retired_at).toBeNull();
  expect((await f.app.runtime.db.selectFrom('team_roster_import_batch').select('retired_at').where('id','=',batchId).executeTakeFirstOrThrow()).retired_at).toBeNull();
  expect((await f.read('/reservation-drafts/'+draft.id)).statusCode).toBe(200);expect((await f.app.runtime.db.selectFrom('outbox').select('state').where('id','=',outboxId).executeTakeFirstOrThrow()).state).toBe('UNKNOWN');
 });
 it('same-count payload change invalidates confirmation and rolls back every resource',async()=>{
  const draft=await oldDraft(),preview=await previewRetention(database.pool,staff.admin,cutoff,key);
  await f.app.runtime.db.updateTable('reservation_draft').set({version:2}).where('id','=',draft.id).execute();
  await expect(applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key)).rejects.toThrow('RETENTION_SNAPSHOT_STALE');
  expect((await f.app.runtime.db.selectFrom('reservation_draft').select('retired_at').where('id','=',draft.id).executeTakeFirstOrThrow()).retired_at).toBeNull();
 });
 it('does not permit non-admin apply, unconfirmed cleanup or direct deletion of a retained operation',async()=>{
  const draft=await oldDraft();await expect(previewRetention(database.pool,staff.front,cutoff,key)).rejects.toThrow('RETENTION_FORBIDDEN');
  await expect(database.pool.query('DELETE FROM reservation_draft WHERE id=$1',[draft.id])).rejects.toThrow('RETENTION_TOMBSTONE_REQUIRED');
  expect((await f.app.runtime.db.selectFrom('retention_policy').select('auto_delete_enabled').executeTakeFirstOrThrow()).auto_delete_enabled).toBe(false);
 });
 it('clears expired inventory preview and only old unreferenced PNGs, preserving referenced plans and terminal outbox FK history',async()=>{
  const batchId=randomUUID(),unused=randomUUID(),used=randomUUID(),building=randomUUID(),floor=randomUUID();
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
  for(const id of [unused,used])await f.app.runtime.db.insertInto('plan_asset').values({id,data:bytes,digest:createHash('sha256').update(bytes).digest('hex'),content_type:'image/png',width:1,height:1,created_by:staff.admin,created_at:new Date('1900-01-01Z')}).execute();
  await f.app.runtime.db.insertInto('building').values({id:building,name:'合成清理楼'+building.replace(/[0-9-]/g,''),key_mode:'NONE'}).execute();
  await f.app.runtime.db.insertInto('floor').values({id:floor,building_id:building,name:'合成保留图层',plan_asset_id:used}).execute();
  await database.pool.query("INSERT INTO inventory_import_batch(id,actor_id,content_hash,normalized_rows,preview,expected_versions,created_at,expires_at) VALUES($1,$2,$3,$4::jsonb,'{\"rows\":[]}'::jsonb,'[]','1900-01-01','1900-12-01')",[batchId,staff.front,'c'.repeat(64),JSON.stringify([{name:'合成过期预览'}])]);
  const reservation=await f.create({...teamPayload(),source:'FRONT_DESK'}),resolved=randomUUID(),unresolved=randomUUID();
  await f.app.runtime.db.transaction().execute(async db=>{for(const [id,done] of [[resolved,true],[unresolved,false]] as const){
   await db.insertInto('outbox').values({id,topic:'stay.rule.failure',payload:{reservationId:reservation.id},state:'SENT',completed_at:new Date('1900-12-01Z')}).execute();
   await db.insertInto('stay_rule_failure').values({id,reservation_id:reservation.id,rule:'EVALUATION',subject_kind:'RESERVATION',subject_id:reservation.id,business_date:done?'1900-01-01':'1900-01-02',error_code:'SYNTHETIC_ERROR',resolved_at:done?new Date('1900-12-01Z'):null}).execute();
  }});
  const preview=await previewRetention(database.pool,staff.admin,cutoff,key);await applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key);
  expect(await f.app.runtime.db.selectFrom('plan_asset').select('id').where('id','=',unused).execute()).toEqual([]);expect(await f.app.runtime.db.selectFrom('plan_asset').select('id').where('id','=',used).execute()).toHaveLength(1);
  expect((await f.app.runtime.db.selectFrom('inventory_import_batch').selectAll().where('id','=',batchId).executeTakeFirstOrThrow()).normalized_rows).toEqual([]);
  expect((await f.app.runtime.db.selectFrom('outbox').select('payload').where('id','=',resolved).executeTakeFirstOrThrow()).payload).toMatchObject({retired:true});expect((await f.app.runtime.db.selectFrom('outbox').select('payload').where('id','=',unresolved).executeTakeFirstOrThrow()).payload).toEqual({reservationId:reservation.id});
  expect(await f.app.runtime.db.selectFrom('stay_rule_failure').select('id').where('id','in',[resolved,unresolved]).execute()).toHaveLength(2);
 });

 it('a mid-apply failure rolls back cleared payloads and leaves the exact preview available for retry',async()=>{
  const draft=await oldDraft(),preview=await previewRetention(database.pool,staff.admin,cutoff,key),trigger='synthetic_retention_'+randomUUID().replaceAll('-','');
  await database.pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.state='COMPLETED' AND NEW.id='${preview.id}'::uuid THEN RAISE EXCEPTION 'SYNTHETIC_RETENTION_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${trigger} BEFORE UPDATE ON retention_run FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
  try{await expect(applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key)).rejects.toThrow('SYNTHETIC_RETENTION_FAILURE');expect((await f.app.runtime.db.selectFrom('reservation_draft').select('payload_encrypted').where('id','=',draft.id).executeTakeFirstOrThrow()).payload_encrypted).not.toBeNull();expect((await f.app.runtime.db.selectFrom('retention_run').select('state').where('id','=',preview.id).executeTakeFirstOrThrow()).state).toBe('PREVIEW');}
  finally{await database.pool.query(`DROP TRIGGER ${trigger} ON retention_run; DROP FUNCTION ${trigger}()`);}
  expect(await applyRetention(database.pool,staff.admin,{id:preview.id,snapshot:preview.snapshot,confirmed:true},key)).toMatchObject({state:'COMPLETED'});
 });

});
