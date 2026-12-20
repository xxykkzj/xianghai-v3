import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AllocationPreviewResponseSchema, RoomResponseSchema, ReservationDraftInputSchema } from '@hms/contracts';
import { resolveProtectedDraft } from '@hms/domain/server';
import { teamFixture, teamPayload } from './team-test-fixtures.js';
import { createApprovalReservation } from '../reservation-orders.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
function payload(count=6){return resolveProtectedDraft(ReservationDraftInputSchema.parse({...teamPayload(count,'PERSON'),source:'DINGTALK',team:null}));}
describe('APR-01 APR-03 worker creation shares the normal reservation core',()=>{
 it('APR-03 six people survive worker creation with null actor and no automatic assignment',async()=>{
  const inboxId=randomUUID(),created=await f.app.runtime.db.transaction().execute(db=>createApprovalReservation(db,f.app.runtime,payload(),{inboxId,actorId:null,requestId:randomUUID()}));
  const reservation=created.reservation;expect(reservation.source).toBe('DINGTALK');expect(reservation.members).toHaveLength(6);expect(reservation.stays).toHaveLength(0);expect(reservation.unassignedMemberIds).toHaveLength(6);
  const row=await f.app.runtime.db.selectFrom('reservation').select('created_by').where('id','=',reservation.id).executeTakeFirstOrThrow();expect(row.created_by).toBeNull();
  const audit=await f.app.runtime.db.selectFrom('audit_event').select(['actor_id','before_after']).where('action','=','reservation.created.from_approval').where('entity_id','=',reservation.id).execute();expect(audit).toHaveLength(1);expect(audit[0]?.actor_id).toBeNull();
  expect(await f.app.runtime.db.selectFrom('room_stay_occupant').select('id').where('reservation_id','=',reservation.id).execute()).toHaveLength(0);
 });
 it('APR-01 INV-H queue failure rolls back reservation, members, identities and audit',async()=>{
  const input=payload(1);input.members[0]!.name='合成审批回滚'+randomUUID().slice(0,8);const name=input.members[0]!.name;
  const send=vi.spyOn(f.app.runtime.boss,'send').mockRejectedValueOnce(new Error('SYNTHETIC_QUEUE_FAILURE'));
  try{await expect(f.app.runtime.db.transaction().execute(db=>createApprovalReservation(db,f.app.runtime,input,{inboxId:randomUUID(),actorId:null,requestId:randomUUID()}))).rejects.toThrow();expect(send).toHaveBeenCalled();}finally{send.mockRestore();}
  expect(await f.app.runtime.db.selectFrom('person').select('id').where('name','=',name).execute()).toHaveLength(0);
  expect(await f.app.runtime.db.selectFrom('reservation_member').select('id').where('name_snapshot','=',name).execute()).toHaveLength(0);
 });
 it('APR-03 source approval cannot create a ROOM_BLOCK reservation',async()=>{
  const input={...payload(),mode:'ROOM_BLOCK' as const};
  await expect(f.app.runtime.db.transaction().execute(db=>createApprovalReservation(db,f.app.runtime,input,{inboxId:randomUUID(),actorId:null,requestId:randomUUID()}))).rejects.toThrow();
 });
});

it('M1-N5 APR-05 INV-01: DingTalk recommendation resolves a reused room number to the active UUID and rejects the archived UUID',async()=>{
 const suffix=syntheticLabel();
 const br=await f.write('/buildings',{name:'合成审批房号'+suffix,keyMode:'NONE'},f.admin);expect(br.statusCode,br.body).toBe(201);const buildingId=br.json<{building:{id:string}}>().building.id;
 const fr=await f.write('/floors',{buildingId,name:'合成一层',sortOrder:1},f.admin);expect(fr.statusCode,fr.body).toBe(201);const floorId=fr.json<{floor:{id:string}}>().floor.id;
 const tr=await f.write('/room-types',{name:'合成审批专用'+suffix,defaultBedCount:1,genderPolicy:'ANY',referencePriceCents:null},f.admin);expect(tr.statusCode,tr.body).toBe(201);const roomTypeId=tr.json<{roomType:{id:string}}>().roomType.id;
 const roomInput={buildingId,floorId,roomTypeId,number:'101',kind:'GUEST',genderPolicyOverride:null,lockCode:null,tags:[],position:null};
 const first=await f.write('/rooms',roomInput,f.admin);expect(first.statusCode,first.body).toBe(201);const old=RoomResponseSchema.parse(first.json()).room;
 expect((await f.write('/rooms/'+old.id+'/archive',{expectedVersion:old.version},f.admin)).statusCode).toBe(200);
 const second=await f.write('/rooms',roomInput,f.admin);expect(second.statusCode,second.body).toBe(201);const fresh=RoomResponseSchema.parse(second.json()).room;
 expect(fresh.id).not.toBe(old.id);
 const input=payload(1),created=await f.app.runtime.db.transaction().execute(db=>createApprovalReservation(db,f.app.runtime,input,{inboxId:randomUUID(),actorId:null,requestId:randomUUID()})),order=created.reservation;
 const recommended=await f.write('/reservations/'+order.id+'/allocation/recommend',{expectedVersion:order.version,strategy:'RECOMMENDED',memberIds:order.members.map(m=>m.id),during:order.during,preferredRoomTypeId:roomTypeId,preferredTags:[]});
 expect(recommended.statusCode,recommended.body).toBe(200);const proposal=AllocationPreviewResponseSchema.parse(recommended.json());expect(proposal.allowed).toBe(true);expect(proposal.placements.map(p=>p.roomId)).toEqual([fresh.id]);expect(proposal.unassignedMemberIds).toEqual([]);
 const placement={clientId:randomUUID(),mode:'PERSON',roomId:old.id,roomVersion:old.version+1,during:order.during,allocationMode:'EXCLUSIVE',memberIds:order.members.map(m=>m.id)};
 const stale=await f.write('/reservations/'+order.id+'/allocation/commit',{expectedVersion:order.version,placements:[placement]});expect(stale.statusCode,stale.body).toBe(409);
 expect(await f.app.runtime.db.selectFrom('room_stay').select('id').where('reservation_id','=',order.id).execute()).toHaveLength(0);
 const oldRow=await f.app.runtime.db.selectFrom('room').select(['id','archived_at']).where('id','=',old.id).executeTakeFirstOrThrow();expect(oldRow.archived_at).not.toBeNull();
 expect((await f.app.runtime.db.selectFrom('bed').select('room_id').where('room_id','=',old.id).execute()).every(b=>b.room_id===old.id)).toBe(true);
});
