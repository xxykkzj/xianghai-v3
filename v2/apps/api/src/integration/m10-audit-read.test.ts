import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { sql } from 'kysely';
import { businessDateAt } from '@hms/domain';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { auditPageSchema, DraftResponseSchema, ReservationResponseSchema, TeamRoomAddResponseSchema, DeskResponseSchema, StaffDeviceCommandResponseSchema, type Reservation } from '@hms/contracts';
import { createDesk, pairDevice, heartbeatDevice } from '../device-control.js';
import { claimCommandOnce, recordDeviceCommandResult } from '../device-command-broker.js';
import { applyDeviceCommandResult } from '../device-command-business.js';
import { digest } from '../security.js';
import { createDevelopmentApplication } from '../dev-application.js';

let app: Awaited<ReturnType<typeof createDevelopmentApplication>>;
let admin = '', front = '', frontCsrf = '', adminCsrf = '';
const origin = 'http://127.0.0.1:5173';
beforeAll(async () => {
 app = await createDevelopmentApplication({ connectionString: inject('databaseUrl'), origin: 'http://127.0.0.1:5173', secureCookies: false, developmentKey: 'synthetic-m10-audit-read-key-32-bytes', personalData: integrationPersonalDataConfig() });
 for (const [id, isAdmin] of [['00000000-0000-4000-8000-000000000001', true], ['00000000-0000-4000-8000-000000000002', false]] as const) {
  const response = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin: 'http://127.0.0.1:5173', 'idempotency-key': randomUUID() }, payload: { staffId: id } });
  expect(response.statusCode).toBe(201);
  const cookie = response.cookies.map(item => item.name + '=' + item.value).join('; ');
  if (isAdmin) { admin = cookie; adminCsrf = response.json<{csrfToken:string}>().csrfToken; } else { front = cookie; frontCsrf = response.json<{csrfToken:string}>().csrfToken; }
 }
});
afterAll(async () => { await app?.close(); });
it.each(['retention_run', 'backup', 'legacy_import', 'person', 'personal_export', 'blacklist_entry', 'blacklist_import', 'device_command', 'device_move_preparation', 'device_pairing', 'room_checkout_intent', 'team_roster_import_batch', 'team_category'])('OPS-01 IDC-04 administrator can follow complete %s history without opaque private values', async entity => {
 const id = randomUUID(), eventId = randomUUID();
 await app.runtime.db.insertInto('audit_event').values({ id: eventId, actor_id: '00000000-0000-4000-8000-000000000001', action: 'synthetic.history', entity_type: entity, entity_id: id, request_id: randomUUID(), before_after: { before: { enabled: true, version: 1 }, after: { enabled: false, version: 2 }, reason: 'SYNTHETIC-PRIVATE-PASSPORT-ALPHA', ciphertext: 'synthetic-sensitive-envelope', name: 'SYNTHETIC-PRIVATE-NAME' } }).execute();
 const result = await app.app.inject({ url: '/api/audit/' + entity + '/' + id, headers: { cookie: admin } });
 expect(result.statusCode).toBe(200);
 const data = auditPageSchema.parse(result.json()); expect(data.events).toHaveLength(1);
 expect(data.events[0]).toMatchObject({ id: eventId, before_after: { before: { enabled: true, version: 1 }, after: { enabled: false, version: 2 } } });
 expect(result.body).not.toContain('SYNTHETIC-PRIVATE'); expect(result.body).not.toContain('synthetic-sensitive-envelope');
 expect((await app.app.inject({ url: '/api/audit/' + entity + '/' + id, headers: { cookie: front } })).statusCode).toBe(403);
});
it('OPS-01 audit keeps safe before/after facts while legacy arbitrary text and nested envelope values stay private', async () => {
 const id = randomUUID();
 await app.runtime.db.insertInto('audit_event').values({ actor_id: null, action: 'synthetic.history', entity_type: 'staff', entity_id: id, request_id: randomUUID(), before_after: { before: { enabled: true, roles: ['FRONT_DESK'], phone: '13800000000' }, after: { enabled: false, roles: [], reason: 'SYNTHETIC-PRIVATE-PASSPORT-BETA' }, nested: { envelope: { ciphertext: 'synthetic-sensitive-envelope' } } } }).execute();
 const result = await app.app.inject({ url: '/api/audit/staff/' + id, headers: { cookie: admin } });
 expect(result.statusCode).toBe(200);
 expect(result.body).not.toContain('SYNTHETIC-PRIVATE'); expect(result.body).not.toContain('synthetic-sensitive-envelope'); expect(result.body).not.toContain('13800000000');
 expect(auditPageSchema.parse(result.json()).events[0]?.before_after).toMatchObject({ before: { enabled: true, roles: ['FRONT_DESK'] }, after: { enabled: false, roles: [] } });
});
it('OPS-01 audit rejects unknown entity and foreign cursor without returning any other object history', async () => {
 for (const path of ['unknown/' + randomUUID(), 'person/not-a-uuid', 'person/' + randomUUID() + '?after=' + randomUUID()]) {
  expect((await app.app.inject({ url: '/api/audit/' + path, headers: { cookie: admin } })).statusCode).toBe(400);
 }
});

const day = (offset = 0) => businessDateAt(new Date(Date.now() + offset * 86400000));
const during = () => ({ from: day(-1), to: day(4) });
const occurrence = { kind: 'NOW' } as const;
function write(url: string, payload: object, method: 'POST'|'PUT' = 'POST', administrator = false) {
 return app.app.inject({ method, url: '/api'+url, payload, headers: { origin, cookie: administrator ? admin : front, 'x-csrf-token': administrator ? adminCsrf : frontCsrf, 'idempotency-key': randomUUID() } });
}
function order(response: Awaited<ReturnType<typeof write>>) { expect(response.statusCode).toBeLessThan(300); return ReservationResponseSchema.parse(response.json()).reservation; }
async function current(id: string) { return order(await app.app.inject({ url: '/api/reservations/'+id, headers: { cookie: admin } })); }
async function create(mode: 'PERSON'|'ROOM_BLOCK' = 'PERSON', source: 'FRONT_DESK'|'TEAM' = 'FRONT_DESK', count = 2) {
 const id=randomUUID(), payload={source,mode,during:during(),contact:null,referrer:null,remarks:'合成审计订单',members:Array.from({length:count},(_,i)=>({id:randomUUID(),personId:null,name:`合成审计来客${i}`,gender:'MALE',phone:null,document:{action:'CLEAR'}}))};
 const saved=await write('/reservation-drafts/'+id,{expectedVersion:0,payload},'PUT'); expect(saved.statusCode).toBe(200);
 return order(await write('/reservations',{draftId:id,draftVersion:DraftResponseSchema.parse(saved.json()).draft.version}));
}
async function room(keyMode: 'NONE'|'MANUAL' = 'NONE') {
 const building=randomUUID(),floor=randomUUID(),type=randomUUID(),id=randomUUID(),suffix=id.slice(0,8);
 await app.runtime.db.transaction().execute(async db=>{
  await db.insertInto('building').values({id:building,name:'合成审计楼'+suffix,key_mode:keyMode}).execute();
  await db.insertInto('floor').values({id:floor,building_id:building,name:'合成审计层'+suffix}).execute();
  await db.insertInto('room_type').values({id:type,name:'合成审计型'+suffix,default_bed_count:3,gender_policy:'ANY'}).execute();
  await db.insertInto('room').values({id,building_id:building,floor_id:floor,room_type_id:type,number:'审计'+suffix,kind:'GUEST'}).execute();
  await db.insertInto('bed').values([1,2,3].map(n=>({id:randomUUID(),room_id:id,label:`合成床${n}`}))).execute();
 }); return {id,version:1};
}
async function allocate(r: Reservation, rooms: {id:string;version:number}[], memberGroups?: string[][]) {
 return order(await write(`/reservations/${r.id}/allocation/commit`,{expectedVersion:r.version,placements:rooms.map((room,i)=>({clientId:randomUUID(),roomId:room.id,roomVersion:room.version,during:r.during,allocationMode:'SHARED',mode:'PERSON',memberIds:memberGroups?.[i]??r.members.map(m=>m.id)}))}));
}
async function history(type:string,id:string) {
 const response=await app.app.inject({url:`/api/audit/${type}/${id}`,headers:{cookie:admin}});expect(response.statusCode).toBe(200);return auditPageSchema.parse(response.json());
}
async function auditId(id:string,action:string) { return (await app.runtime.db.selectFrom('audit_event').select('id').where('entity_id','=',id).where('action','=',action).orderBy('recorded_at','desc').orderBy('id','desc').executeTakeFirstOrThrow()).id; }
async function expectEvent(type:string,id:string,eventId:string,exists=true) { expect((await history(type,id)).events.some(e=>e.id===eventId)).toBe(exists); }

it('OPS-01 real creation and reallocation histories include new and replaced rooms without unchanged-room contamination',async()=>{
 let r=await create();const [a,b,c]=await Promise.all([room(),room(),room()]);const first=r.members[0]!,second=r.members[1]!;
 const creation=await auditId(r.id,'reservation.created');await expectEvent('person',first.personId,creation);
 r=await allocate(r,[a,b],[[first.id],[second.id]]);const initial=await auditId(r.id,'reservation.allocated');
 for(const target of [a.id,b.id])await expectEvent('room',target,initial);
 const unchanged=r.stays.find(s=>s.roomId===b.id)!;
 r=order(await write(`/reservations/${r.id}/allocation/commit`,{expectedVersion:r.version,placements:[{clientId:randomUUID(),roomId:c.id,roomVersion:1,during:r.during,allocationMode:'SHARED',mode:'PERSON',memberIds:[first.id]},{clientId:randomUUID(),stayId:unchanged.id,roomId:b.id,roomVersion:1,during:r.during,allocationMode:'SHARED',mode:'PERSON',memberIds:[second.id]}]}));
 const changed=await auditId(r.id,'reservation.allocated');for(const target of [a.id,c.id])await expectEvent('room',target,changed);await expectEvent('room',b.id,changed,false);
 await expectEvent('person',first.personId,changed);await expectEvent('person',second.personId,changed,false);
 const page=await history('person',first.personId);expect(JSON.stringify(page)).not.toContain(second.personId);expect(JSON.stringify(page)).not.toContain(second.id);expect(JSON.stringify(page)).not.toContain(unchanged.id);
});
it('OPS-01 real partial arrival, move both ends, departure and cleaning follow the selected person only',async()=>{
 let r=await create();const source=await room(),target=await room();r=await allocate(r,[source]);const stay=r.stays[0]!,selected=stay.occupants![0]!,other=stay.occupants![1]!;
 r=order(await write(`/reservations/${r.id}/stays/check-in`,{expectedVersion:r.version,occurrence,selections:[{scope:'PEOPLE',stayId:stay.id,expectedStayVersion:stay.version,occupantIds:[selected.id]}]}));
 const arrival=await auditId(r.id,'reservation.stays.checked_in');await expectEvent('person',selected.personId,arrival);await expectEvent('person',other.personId,arrival,false);
 const destination=randomUUID();r=order(await write(`/reservations/${r.id}/stays/${stay.id}/move`,{expectedVersion:r.version,expectedStayVersion:r.stays.find(s=>s.id===stay.id)!.version,scope:'PEOPLE',occupantIds:[selected.id],targetRoomId:target.id,targetRoomVersion:1,targetStayId:destination,allocationMode:'SHARED',targetManualCards:[],reason:'合成换房核对',occurrence}));
 const moved=await auditId(r.id,'reservation.stay.moved');for(const id of [source.id,target.id])await expectEvent('room',id,moved);await expectEvent('person',selected.personId,moved);await expectEvent('person',other.personId,moved,false);
 const targetStay=r.stays.find(s=>s.id===destination)!;
 r=order(await write(`/reservations/${r.id}/stays/check-out`,{expectedVersion:r.version,occurrence,selections:[{scope:'ROOM',stayId:destination,expectedStayVersion:targetStay.version,returnCardIds:[],capacityDisposition:'RELEASE'}]}));
 const departure=await auditId(r.id,'reservation.stays.checked_out');await expectEvent('room',target.id,departure);await expectEvent('person',selected.personId,departure);await expectEvent('person',other.personId,departure,false);
 const task=await app.runtime.db.selectFrom('task').selectAll().where('room_id','=',target.id).where('type','=','CLEANING').executeTakeFirstOrThrow();
 expect((await write(`/tasks/${task.id}/start`,{expectedVersion:task.version},'POST',true)).statusCode).toBe(200);
 const started=await auditId(task.id,'task.start');await expectEvent('room',target.id,started);await expectEvent('person',selected.personId,started);await expectEvent('person',other.personId,started,false);
 const snapshot=await history('person',selected.personId);expect(JSON.stringify(snapshot)).not.toContain(other.id);expect(JSON.stringify(snapshot)).not.toContain(other.personId);
});
it('OPS-01 cancellation and restoration include unallocated members while scoping per-person metadata',async()=>{
 let r=await create();const person=r.members[0]!,other=r.members[1]!;
 r=order(await write(`/reservations/${r.id}/cancel`,{expectedVersion:r.version,reason:'合成审计取消'}));const cancelled=await auditId(r.id,'reservation.cancelled');await expectEvent('person',person.personId,cancelled);
 const cancellation=await app.runtime.db.selectFrom('reservation').select('last_cancellation_event_id').where('id','=',r.id).executeTakeFirstOrThrow();
 r=order(await write(`/reservations/${r.id}/restore`,{expectedVersion:r.version,cancellationEventId:cancellation.last_cancellation_event_id}));
 const restored=await auditId(r.id,'reservation.restored');await expectEvent('person',person.personId,restored);
 expect(JSON.stringify(await history('person',person.personId))).not.toContain(other.id);
});
it('OPS-01 whole-order team date changes are related to replaced room and historical member, not just current stays',async()=>{
 let r=await create('PERSON','TEAM',1);const target=await room();r=await allocate(r,[target]);const stay=r.stays[0]!,person=r.members[0]!;
 const d=DraftResponseSchema.parse((await write(`/reservations/${r.id}/draft`,{draftId:randomUUID(),expectedVersion:r.version})).json()).draft;
 const saved=await write('/reservation-drafts/'+d.id,{expectedVersion:d.version,payload:{...d.payload,during:{from:day(1),to:day(3)},members:d.payload.members.map(m=>({...m,document:{action:'KEEP'}}))}},'PUT');expect(saved.statusCode).toBe(200);
 r=order(await write(`/reservations/${r.id}/team-roster`,{expectedVersion:r.version,draftId:d.id,draftVersion:DraftResponseSchema.parse(saved.json()).draft.version},'PUT'));
 expect(r.stays.find(s=>s.id===stay.id)?.status).toBe('REPLACED');const updated=await auditId(r.id,'reservation.team-roster.updated');await expectEvent('room',target.id,updated);await expectEvent('person',person.personId,updated);
});
it('OPS-01 team add/remove room-block actions are found through exact addedStayIds and stayId',async()=>{
 let r=await create('ROOM_BLOCK','TEAM',0);const target=await room();
 const addedResponse=await write(`/reservations/${r.id}/team-rooms/add`,{expectedVersion:r.version,placements:[{clientId:randomUUID(),roomId:target.id,roomVersion:1,during:r.during,mode:'ROOM_BLOCK',allocationMode:'EXCLUSIVE',gender:'MALE'}]});expect(addedResponse.statusCode).toBe(200);r=TeamRoomAddResponseSchema.parse(addedResponse.json()).reservation;
 const added=await auditId(r.id,'reservation.team-rooms.added');await expectEvent('room',target.id,added);
 r=order(await write(`/reservations/${r.id}/team-rooms/${r.stays[0]!.id}/remove`,{expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,kind:'UNUSED',reason:'合成减房说明',occurrence}));
 await expectEvent('room',target.id,await auditId(r.id,'reservation.team-room.removed'));
});
it('OPS-01 relationship pagination uses global time/id order and rejects unrelated cursor even under one reservation',async()=>{
 let r=await create();const target=await room();r=await allocate(r,[target]);const stay=r.stays[0]!,own=stay.occupants![0]!,other=stay.occupants![1]!;
 const rows=Array.from({length:105},()=>({id:randomUUID(),actor_id:null,action:'reservation.stays.checked_in',entity_type:'reservation',entity_id:r.id,request_id:randomUUID(),recorded_at:new Date('2098-01-01T00:00:00Z'),before_after:{affectedStayIds:[stay.id],affectedOccupantIds:[own.id],type:'STAYS_CHECKED_IN'}}));
 const outsider={...rows[0]!,id:randomUUID(),before_after:{affectedStayIds:[stay.id],affectedOccupantIds:[other.id],type:'STAYS_CHECKED_IN'}};
 await app.runtime.db.insertInto('audit_event').values([...rows,outsider]).execute();
 await app.runtime.db.insertInto('audit_event').values({id:randomUUID(),actor_id:null,action:'synthetic.direct',entity_type:'person',entity_id:own.personId,request_id:randomUUID(),recorded_at:sql<Date>`'2098-01-01 00:00:00.000001+00'::timestamptz`,before_after:{enabled:true}}).execute();
 const expected=(await app.runtime.db.selectFrom('audit_event').select('id').where(eb=>eb.or([eb('id','in',rows.map(e=>e.id)),eb.and([eb('entity_type','=','person'),eb('entity_id','=',own.personId)]),eb.and([eb('entity_id','=',r.id),eb('action','in',['reservation.created','reservation.allocated'])])])).orderBy('recorded_at').orderBy('id').execute()).map(e=>e.id);
 const ids:string[]=[];let after:string|null=null;let pages=0;
 do{const response=await app.app.inject({url:`/api/audit/person/${own.personId}${after?'?after='+after:''}`,headers:{cookie:admin}});expect(response.statusCode).toBe(200);const page=auditPageSchema.parse(response.json());const uppercase=await app.app.inject({url:`/api/audit/person/${own.personId.toUpperCase()}${after?'?after='+after.toUpperCase():''}`,headers:{cookie:admin}});expect(uppercase.statusCode).toBe(200);expect(uppercase.json()).toEqual(response.json());expect(page.events.length).toBeGreaterThan(0);expect(JSON.stringify(page)).not.toContain(other.id);ids.push(...page.events.map(e=>e.id));after=page.nextCursor;expect(++pages).toBeLessThan(5);}while(after);
 expect(ids).toEqual(expected);expect(new Set(ids).size).toBe(ids.length);expect(pages).toBe(2);
 expect((await app.app.inject({url:`/api/audit/person/${own.personId}?after=${outsider.id}`,headers:{cookie:admin}})).statusCode).toBe(400);
 expect((await app.app.inject({url:`/api/audit/person/${own.personId}`,headers:{cookie:front}})).statusCode).toBe(403);
});
it('OPS-01 IDC-04 person export creation and download follow only explicitly selected people without decrypting audit context',async()=>{
 const r=await create('PERSON','FRONT_DESK',3),selected=r.members.slice(0,2),other=r.members[2]!;
 const response=await write('/people/exports',{personIds:selected.map(m=>m.personId),includeFullDocument:false,reason:'合成审计导出核对'},'POST',true);expect(response.statusCode).toBe(201);
 const key=response.json<{key:string}>().key;const download=await app.app.inject({url:`/api/people/exports/${key}/file`,headers:{cookie:admin}});expect(download.statusCode).toBe(200);
 const created=await auditId(key,'people.export'),downloaded=await auditId(key,'people.export.downloaded');
 for(const event of [created,downloaded]){await expectEvent('person',selected[0]!.personId,event);await expectEvent('person',other.personId,event,false);}
 expect(await history('person',selected[0]!.personId.toUpperCase())).toEqual(await history('person',selected[0]!.personId));const text=JSON.stringify(await history('person',selected[0]!.personId));expect(text).not.toContain(selected[1]!.personId);expect(text).not.toContain(other.personId);expect(text).not.toContain('合成审计来客');
});

it('OPS-01 real device issuance, durable report and card identity audit follow room, person and reservation without exposing physical card data',async()=>{
 let r=await create('PERSON','FRONT_DESK',1);const target=await room();r=await allocate(r,[target]);const stay=r.stays[0]!,person=r.members[0]!;
 const catalog=await app.runtime.db.selectFrom('room').select('building_id').where('id','=',target.id).executeTakeFirstOrThrow();
 await app.runtime.db.updateTable('room').set({lock_code:'301'+target.id.slice(0,6)}).where('id','=',target.id).execute();await app.runtime.db.updateTable('building').set({key_mode:'DEVICE'}).where('id','=',catalog.building_id).execute();
 const expiry=await app.runtime.db.selectFrom('stay_settings').select('card_expiry_local_time').executeTakeFirstOrThrow();await app.runtime.db.updateTable('stay_settings').set({card_expiry_local_time:'12:00:00'}).execute();
 try {
  const desk=DeskResponseSchema.parse((await app.runtime.db.transaction().execute(db=>createDesk(db,'00000000-0000-4000-8000-000000000001',{name:'合成审计桌'+target.id.slice(0,8),buildingIds:[catalog.building_id],staffIds:['00000000-0000-4000-8000-000000000002']}))).body).desk;
  const code=randomBytes(32).toString('base64url'),secret=randomBytes(32).toString('base64url');
  await app.runtime.db.insertInto('device_pairing').values({id:randomUUID(),desk_id:desk.id,created_by:'00000000-0000-4000-8000-000000000001',code_digest:digest(`device-pairing:v1:${code}`),created_at:sql<Date>`statement_timestamp()`,expires_at:sql<Date>`statement_timestamp()+interval '10 minutes'`}).execute();
  const {device}=await app.runtime.db.transaction().execute(db=>pairDevice(db,{pairingCode:code,clientSecret:secret,programVersion:'0.10.0-synthetic'},randomUUID()));const authorization=`Device ${device.id}.${secret}`;
  await app.runtime.db.transaction().execute(db=>heartbeatDevice(db,authorization,randomUUID(),{programVersion:'0.10.0-synthetic',adapterState:'READY',executingCommandId:null}));
  const created=await write('/device-commands',{kind:'ISSUE',deskId:desk.id,roomStayId:stay.id,expectedStayVersion:stay.version,amount:1});expect(created.statusCode).toBe(201);const command=StaffDeviceCommandResponseSchema.parse(created.json()).command;
  const lease=(await claimCommandOnce(app.runtime.db,authorization,randomUUID(),true)).command;expect(lease?.id).toBe(command.id);if(lease?.payload.kind!=='ISSUE')throw new Error('SYNTHETIC_ISSUE_LEASE_REQUIRED');
  await recordDeviceCommandResult(app.runtime.db,authorization,command.id,randomUUID(),{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[{chipSerial:'SYNTHETIC-PRIVATE-CHIP',validFrom:lease.payload.validFrom,validUntil:lease.payload.validUntil}]});await applyDeviceCommandResult(app.runtime.db,command.id);
  const card=await app.runtime.db.selectFrom('key_card').selectAll().where('room_stay_id','=',stay.id).executeTakeFirstOrThrow();
  expect((await write(`/key-cards/${card.id}/printed-number`,{expectedVersion:card.version,printedCardNumber:'989123',reason:'合成补卡号说明'})).statusCode).toBe(200);
  const ids=(await app.runtime.db.selectFrom('audit_event').select('id').where('entity_type','=','device_command').where('entity_id','=',command.id).execute()).map(e=>e.id);expect(ids.length).toBeGreaterThanOrEqual(4);
  const printed=await auditId(r.id,'reservation.card.printed-number');
  for(const [type,id] of [['room',target.id],['person',person.personId],['reservation',r.id]])for(const event of [...ids,printed])await expectEvent(type!,id!,event);
  const text=JSON.stringify(await history('person',person.personId));expect(text).not.toContain('SYNTHETIC-PRIVATE-CHIP');expect(text).not.toContain('989123');expect(text).not.toContain(secret);
  expect((await current(r.id)).stays[0]?.id).toBe(stay.id);
 } finally {await app.runtime.db.updateTable('stay_settings').set({card_expiry_local_time:expiry.card_expiry_local_time}).execute();}
});
it('OPS-01 removed historical members retain their actual update but do not inherit later whole-order metadata edits',async()=>{
 let r=await create();const removed=r.members[0]!,remaining=r.members[1]!;
 async function edit(remove:boolean){
  const response=await write(`/reservations/${r.id}/draft`,{draftId:randomUUID(),expectedVersion:r.version});expect(response.statusCode).toBe(200);const draft=DraftResponseSchema.parse(response.json()).draft;
  const saved=await write('/reservation-drafts/'+draft.id,{expectedVersion:draft.version,payload:{...draft.payload,remarks:remove?'合成移出说明':'合成后续备注',members:draft.payload.members.filter(m=>!remove||m.id!==removed.id).map(m=>({...m,document:{action:'KEEP'}}))}},'PUT');expect(saved.statusCode).toBe(200);
  r=order(await write(`/reservations/${r.id}`,{expectedVersion:r.version,draftId:draft.id,draftVersion:DraftResponseSchema.parse(saved.json()).draft.version},'PUT'));return auditId(r.id,'reservation.updated');
 }
 const removal=await edit(true);await expectEvent('person',removed.personId,removal);const later=await edit(false);await expectEvent('person',removed.personId,later,false);await expectEvent('person',remaining.personId,later);
});
