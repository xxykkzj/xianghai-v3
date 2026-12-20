import { describe, expect, it } from 'vitest';
import * as domain from '../src/index.js';
import type { AllocationContext, AllocationRoomFact } from '../src/allocation.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const during={from:'2099-06-01',to:'2099-06-05'};
const room=(n:number):AllocationRoomFact=>({id:id(n),version:1,number:`合成${n}`,kind:'GUEST',genderPolicy:'ANY',bedIds:[id(n+1000),id(n+2000)],roomTypeId:null,tags:[],archived:false,closures:[]});
const context=(mode:'PERSON'|'ROOM_BLOCK'='ROOM_BLOCK'):AllocationContext=>({reservation:{id:id(1),mode,during,status:'ACTIVE'},members:[],rooms:[room(10),room(11),room(12)],stays:[{id:id(2),reservationId:id(1),reservationReference:'合成原单',roomId:id(10),during,status:'RESERVED',allocationMode:'EXCLUSIVE',gender:'MALE',bedAssignments:[],heldBedIds:room(10).bedIds,hasUnreturnedCards:true}],personHolds:[]});
const row=(n:number)=>({clientId:id(n+100),roomId:id(n),roomVersion:1,mode:'ROOM_BLOCK' as const,allocationMode:'EXCLUSIVE' as const,gender:'FEMALE' as const,during});
describe('TEAM-03 TEAM-04 TEAM-08 pure additional plans',()=>{
 it('TEAM-04 only validates added rooms and preserves original reserved cards and all facts',()=>{
  const c=context(),before=JSON.stringify(c);const p=domain.validateAdditionalTeamRooms(c,[row(11)]);
  expect(p.allowed).toBe(true);expect(p.placements.map(r=>r.roomId)).toEqual([id(11)]);expect(JSON.stringify(c)).toBe(before);
  expect(domain.validateAdditionalTeamRooms(c,[row(10)]).allowed).toBe(false);
 });
 it('TEAM-03 ROOM_BLOCK creates capacity only and never fabricates roster assignments',()=>{
  const c=context();c.members=[{id:id(80),personId:id(81),gender:'MALE',status:'ACTIVE'}];
  const p=domain.validateAdditionalTeamRooms(c,[row(11)]);expect(p.placements[0]?.heldBedIds).toHaveLength(2);expect(p.placements[0]?.bedAssignments).toEqual([]);expect(p.unassignedMemberIds).toEqual([]);
 });
 it('TEAM-04 added dates preserve adjacency and do not create a convex hull',()=>{
  const c=context();c.stays=[{...c.stays[0]!,during:{from:'2099-06-02',to:'2099-06-03'}}];
  const p=domain.validateAdditionalTeamRooms(c,[{...row(10),clientId:id(40),during:{from:'2099-06-01',to:'2099-06-02'}},{...row(10),clientId:id(41),during:{from:'2099-06-03',to:'2099-06-05'}}]);expect(p.allowed).toBe(true);
 });
 it('TEAM-08 declared room groups share inventory and do not reuse the occupied original room',()=>{
  const c=context();const p=domain.recommendTeamRooms(c,{expectedVersion:1,during,groups:[{clientId:id(50),gender:'MALE',roomCount:1,preferredRoomTypeId:null,preferredTags:[]},{clientId:id(51),gender:'FEMALE',roomCount:1,preferredRoomTypeId:null,preferredTags:[]}]});
  expect(p.allowed).toBe(true);expect(new Set(p.placements.map(r=>r.roomId)).size).toBe(2);expect(p.placements.some(r=>r.roomId===id(10))).toBe(false);expect(p.placements.every(r=>r.bedAssignments.length===0)).toBe(true);
 });
 it('TEAM-08 one selected batch splits mixed genders with shared inventory and keeps every selected person',()=>{
  const c=context('PERSON');c.stays=[];c.members=[1,2,3,4].map(n=>({id:id(n+60),personId:id(n+70),gender:n%2?'MALE':'FEMALE',status:'ACTIVE'}));
  const p=domain.recommendTeamAllocation(c,{expectedVersion:1,memberIds:c.members.map(m=>m.id),during,strategy:'ALL_TOGETHER',splitByGender:true,preferredRoomTypeId:null,preferredTags:[]});
  expect(p.allowed).toBe(true);expect(p.placements).toHaveLength(2);expect(new Set(p.placements.map(r=>r.roomId)).size).toBe(2);expect(p.placements.flatMap(r=>r.bedAssignments.map(a=>a.memberId)).sort()).toEqual(c.members.map(m=>m.id).sort());
 });
 it('TEAM-08 insufficient rooms yields an actionable rejection with unassigned people retained',()=>{
  const c=context('PERSON');c.rooms=[];c.stays=[];c.members=[{id:id(61),personId:id(71),gender:'MALE',status:'ACTIVE'}];
  const p=domain.recommendTeamAllocation(c,{expectedVersion:1,memberIds:[id(61)],during,strategy:'RECOMMENDED',splitByGender:true,preferredRoomTypeId:null,preferredTags:[]});expect(p.allowed).toBe(false);expect(p.unassignedMemberIds).toEqual([id(61)]);expect(p.issues[0]?.code).toBe('ALLOCATION_CAPACITY');
 });
});

it.each(['EACH_PERSON','ALL_TOGETHER','GROUP_SIZE','RECOMMENDED'] as const)('TEAM-08 %s gender proposals conserve all selected members and keep other roster members unassigned', strategy => {
 const c=context('PERSON');c.stays=[];c.rooms=Array.from({length:25},(_,i)=>({...room(100+i),bedIds:Array.from({length:12},(_,n)=>id(20000+i*20+n))}));
 c.members=Array.from({length:25},(_,i)=>({id:id(5000+i),personId:id(6000+i),gender:i%2?'FEMALE':'MALE',status:'ACTIVE'}));
 const selected=c.members.slice(0,24),before=JSON.stringify(c);
 const p=domain.recommendTeamAllocation(c,{expectedVersion:1,memberIds:selected.map(m=>m.id),during,strategy,...(strategy==='GROUP_SIZE'?{groupSize:4}:{}),splitByGender:true,preferredRoomTypeId:null,preferredTags:[]});
 expect(p.allowed).toBe(true);
 const assigned=p.placements.flatMap(row=>row.bedAssignments.map(a=>a.memberId));
 expect(assigned.sort()).toEqual(selected.map(m=>m.id).sort());expect(new Set(assigned).size).toBe(24);
 expect(p.unassignedMemberIds).toEqual([c.members[24]!.id]);
 for (const row of p.placements) expect(new Set(row.bedAssignments.map(a=>c.members.find(m=>m.id===a.memberId)!.gender)).size).toBe(1);
 expect(JSON.stringify(c)).toBe(before);
});
it('TEAM-04 TEAM-08 the next PERSON batch preserves issued-card stays and checks prior person claims', () => {
 const c=context('PERSON');c.rooms=[room(10),room(11),room(12)];
 c.members=[{id:id(61),personId:id(71),gender:'MALE',status:'ACTIVE'},{id:id(62),personId:id(72),gender:'FEMALE',status:'ACTIVE'}];
 c.stays=[{...c.stays[0]!,bedAssignments:[{memberId:id(61),personId:id(71),bedId:room(10).bedIds[0]!}]}];
 c.personHolds=[{personId:id(71),memberId:id(61),stayId:id(2),reservationId:id(1),reservationReference:'合成原单',during}];
 const request={expectedVersion:1,during,strategy:'RECOMMENDED' as const,splitByGender:true as const,preferredRoomTypeId:null,preferredTags:[]};
 const p=domain.recommendTeamAllocation(c,{...request,memberIds:[id(62)]});
 expect(p.allowed).toBe(true);expect(p.unassignedMemberIds).toEqual([]);
 expect(p.placements.flatMap(row=>row.bedAssignments.map(a=>a.memberId))).toEqual([id(62)]);
 expect(p.placements.every(row=>row.roomId!==id(10))).toBe(true);
 expect(domain.recommendTeamAllocation(c,{...request,memberIds:[id(61)]}).allowed).toBe(false);
});
it('TEAM-08 500-person selected roster remains conserved through five APPEND batches', () => {
 const c=context('PERSON');c.stays=[];
 c.rooms=Array.from({length:130},(_,i)=>({...room(100+i),bedIds:Array.from({length:4},(_,n)=>id(20000+i*4+n))}));
 c.members=Array.from({length:500},(_,i)=>({id:id(5000+i),personId:id(6000+i),gender:i%2?'FEMALE':'MALE',status:'ACTIVE'}));
 const assigned:string[]=[];
 for(let batch=0;batch<5;batch++){
  const memberIds=c.members.slice(batch*100,(batch+1)*100).map(m=>m.id);
  const p=domain.recommendTeamAllocation(c,{expectedVersion:1,memberIds,during,strategy:'GROUP_SIZE',groupSize:4,splitByGender:true,preferredRoomTypeId:null,preferredTags:[]});
  expect(p.allowed).toBe(true);
  const newlyAssigned=p.placements.flatMap(row=>row.bedAssignments.map(a=>a.memberId));
  expect(newlyAssigned.sort()).toEqual([...memberIds].sort());assigned.push(...newlyAssigned);
  expect(p.unassignedMemberIds).toHaveLength(500-assigned.length);
  c.stays=[...c.stays,...p.placements.map(row=>({id:row.clientId,reservationId:c.reservation.id,reservationReference:'合成法会',roomId:row.roomId,during:row.during,status:'RESERVED' as const,allocationMode:row.allocationMode,gender:row.gender,bedAssignments:row.bedAssignments,heldBedIds:row.heldBedIds,hasUnreturnedCards:false}))];
 }
 expect(assigned.sort()).toEqual(c.members.map(m=>m.id).sort());
 expect(new Set(assigned).size).toBe(500);
 expect(new Set(c.stays.flatMap(stay=>stay.heldBedIds)).size).toBe(500);
});
it('TEAM-03 TEAM-08 insufficient ROOM_BLOCK capacity returns only valid partial suggestions without fabricated occupants', () => {
 const c=context(),before=JSON.stringify(c);
 const p=domain.recommendTeamRooms(c,{expectedVersion:1,during,groups:[{clientId:id(50),gender:'FEMALE',roomCount:3,preferredRoomTypeId:null,preferredTags:[]}]});
 expect(p.allowed).toBe(false);expect(p.placements).toHaveLength(2);expect(p.issues.length).toBeGreaterThan(0);
 expect(p.placements.every(row=>row.bedAssignments.length===0&&row.allocationMode==='EXCLUSIVE')).toBe(true);
 expect(p.unassignedMemberIds).toEqual([]);expect(JSON.stringify(c)).toBe(before);
});
