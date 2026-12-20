import { describe, expect, it } from 'vitest';
import { completedAllocationMemberIds, findRosterOverlapWarnings, generateAllocationProposal, validateAllocation, type AllocationContext, type AllocationRoomFact } from '../src/allocation.js';
import type { AllocationPlacement } from '@hms/contracts';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const during = { from: '2026-10-03', to: '2026-10-05' };
const room = (n: number, beds: number): AllocationRoomFact => ({ id: id(n), version: 1, number: `A${n}`, kind: 'GUEST', genderPolicy: 'ANY', bedIds: Array.from({ length: beds }, (_, i) => id(n * 100 + i)), roomTypeId: id(900), tags: [], archived: false, closures: [] });
const context = (count = 3): AllocationContext => ({ reservation: { id: id(990), mode: 'PERSON', during, status: 'ACTIVE' }, members: Array.from({ length: count }, (_, i) => ({ id: id(i + 1), personId: id(i + 501), gender: 'MALE', status: 'ACTIVE' })), rooms: [room(10, 1), room(11, 1), room(12, 1), room(13, 3), room(14, 4), room(15, 2), room(16, 2)], stays: [], personHolds: [] });
const row = (r: number, members: number[], exclusive = false): AllocationPlacement => ({ clientId: id(r + 100), mode: 'PERSON', roomId: id(r), roomVersion: 1, during, allocationMode: exclusive ? 'EXCLUSIVE' : 'SHARED', memberIds: members.map(id) });
describe('allocation domain', () => {
  it('[ALLOC-01][ALLOC-03] accepts all four frontline arrangements and keeps empty exclusive beds held', () => {
    for (const placements of [[row(10,[1],true),row(11,[2],true),row(12,[3],true)],[row(13,[1,2,3])],[row(14,[1,2,3],true)],[row(14,[1,2,3])],[row(15,[1,2]),row(16,[3],true)]]) {
      const result = validateAllocation(context(), placements); expect(result.allowed).toBe(true); expect(result.unassignedMemberIds).toEqual([]);
      expect(result.placements.flatMap((p) => p.bedAssignments).map((a) => a.memberId).sort()).toEqual([id(1),id(2),id(3)]);
    }
    const exclusive = validateAllocation(context(), [row(14,[1,2,3],true)]).placements[0]!;
    expect(exclusive.heldBedIds).toHaveLength(4); expect(exclusive.bedAssignments).toHaveLength(3);
    expect(validateAllocation(context(), [row(14,[1,2,3])]).placements[0]!.heldBedIds).toHaveLength(3);
  });
  it('[ALLOC-02][ALLOC-09] rejects mixed gender even in ANY, wrong policy, insufficient beds and closure with actionable facts', () => {
    const mixed = context(); mixed.members = mixed.members.map((m, i) => i === 1 ? { ...m, gender: 'FEMALE' } : m);
    expect(validateAllocation(mixed,[row(13,[1,2,3])]).issues[0]?.code).toBe('ALLOCATION_GENDER');
    const wrong = context(); wrong.rooms = [{ ...room(13,3), genderPolicy: 'FEMALE' }];
    expect(validateAllocation(wrong,[row(13,[1,2,3])]).issues[0]?.message).toContain('女众房');
    expect(validateAllocation(context(4),[row(13,[1,2,3,4])]).issues[0]?.code).toBe('ALLOCATION_CAPACITY');
    const closed = context(); closed.rooms = [{ ...room(13,3), closures: [{ during, reason: '合成维修' }] }];
    expect(validateAllocation(closed,[row(13,[1])]).issues[0]).toMatchObject({ code: 'ALLOCATION_CLOSED', during });
  });
  it('[ALLOC-03][INV-A][INV-D] shared fourth guest succeeds, exclusive blocks, adjacent dates are available', () => {
    const c = context(4); c.stays = [{ id:id(700), reservationId:id(701),reservationReference:'SYN-OTHER',roomId:id(14),during,status:'RESERVED',allocationMode:'SHARED',gender:'MALE',bedAssignments:[],heldBedIds:room(14,4).bedIds.slice(0,3),hasUnreturnedCards:false }];
    expect(validateAllocation(c,[row(14,[4])]).allowed).toBe(true);
    c.stays = c.stays.map((stay)=>({...stay,allocationMode:'EXCLUSIVE',heldBedIds:room(14,4).bedIds}));
    expect(validateAllocation(c,[row(14,[4])]).allowed).toBe(false);
    c.stays = c.stays.map((stay)=>({...stay,during:{from:'2026-10-01',to:during.from}}));
    expect(validateAllocation(c,[row(14,[4])]).allowed).toBe(true);
  });
  it('[ALLOC-05][ALLOC-07] partial allocation preserves unassigned members and already checked-in members cannot be moved', () => {
    expect(validateAllocation(context(),[row(15,[1,2])]).unassignedMemberIds).toEqual([id(3)]);
    const c=context(); c.stays=[{id:id(700),reservationId:c.reservation.id,reservationReference:'SYN',roomId:id(15),during,status:'IN_HOUSE',allocationMode:'SHARED',gender:'MALE',bedAssignments:[{memberId:id(1),personId:id(501),bedId:id(1500)}],heldBedIds:[id(1500)],hasUnreturnedCards:false}];
    expect(validateAllocation(c,[row(16,[2,3])]).unassignedMemberIds).toEqual([]);
    expect(validateAllocation(c,[{...row(16,[1]),stayId:id(700)}]).issues.some((i)=>i.code==='RESERVATION_STATE_CONFLICT')).toBe(true);
  });
  it('[INV-C][ALLOC-05] different member IDs cannot bypass stable person identity and submitted rows cannot duplicate members', () => {
    const c=context();c.personHolds=[{personId:id(501),memberId:id(900),stayId:id(700),reservationId:id(701),reservationReference:'SYN-OTHER',during}];
    expect(validateAllocation(c,[row(10,[1])]).issues.some((i)=>i.code==='PERSON_STAY_CONFLICT')).toBe(true);
    expect(validateAllocation(context(),[row(10,[1]),row(11,[1])]).issues.some((i)=>i.code==='MEMBER_ALREADY_ASSIGNED')).toBe(true);
  });
  it('[ALLOC-04][ALLOC-06] three shortcuts only propose, soft preferences rank candidates, failure never loses members', () => {
    const c=context(); const base={expectedVersion:1,memberIds:[id(1),id(2),id(3)],during,preferredRoomTypeId:null,preferredTags:[]};
    const before=JSON.stringify(c);
    expect(generateAllocationProposal(c,{...base,strategy:'EACH_PERSON'}).placements).toHaveLength(3);
    const all=generateAllocationProposal(c,{...base,strategy:'ALL_TOGETHER'});expect(all.placements).toHaveLength(1);expect(all.placements[0]?.allocationMode).toBe('EXCLUSIVE');expect(all.placements[0]?.roomId).toBe(id(13));
    expect(generateAllocationProposal(c,{...base,strategy:'GROUP_SIZE',groupSize:2}).placements.map(p=>p.bedAssignments.length)).toEqual([2,1]);
    const empty={...c,rooms:[]};expect(generateAllocationProposal(empty,{...base,strategy:'RECOMMENDED'}).unassignedMemberIds).toEqual([id(1),id(2),id(3)]);
    expect(JSON.stringify(c)).toBe(before);
  });
  it('[ALLOC-02][INV-D] disjoint rows leave their gap free instead of occupying a convex date envelope', () => {
    const c=context(2);c.reservation.during={from:'2026-10-01',to:'2026-10-07'};
    c.stays=[{id:id(700),reservationId:id(701),reservationReference:'SYN-GAP',roomId:id(10),during:{from:'2026-10-03',to:'2026-10-05'},status:'RESERVED',allocationMode:'SHARED',gender:'FEMALE',bedAssignments:[],heldBedIds:[id(1000)],hasUnreturnedCards:false}];
    const rows:AllocationPlacement[]=[{...row(10,[1]),clientId:id(100),during:{from:'2026-10-01',to:'2026-10-03'}},{...row(10,[2]),clientId:id(101),during:{from:'2026-10-05',to:'2026-10-07'}}];
    expect(validateAllocation(c,rows).allowed).toBe(true);
  });
  it('[RES-01][INV-C][INV-J] C2 ROOM_BLOCK roster overlap is an acknowledgeable warning, not a person hold or inflated count', () => {
    const c=context();c.reservation.mode='ROOM_BLOCK';const facts=[{personId:id(501),reservationId:id(701),reservationReference:'SYN-PERSON',mode:'PERSON' as const,during}];
    const warnings=findRosterOverlapWarnings(c,facts);expect(warnings).toHaveLength(1);expect(warnings[0]?.kind).toBe('ROSTER_OVERLAP');
    expect(findRosterOverlapWarnings(c,facts,[warnings[0]!.id])[0]?.acknowledged).toBe(true);
    const plan:AllocationPlacement={clientId:id(100),mode:'ROOM_BLOCK',roomId:id(13),roomVersion:1,during,allocationMode:'EXCLUSIVE',gender:'MALE'};
    const result=validateAllocation(c,[plan]);expect(result.allowed).toBe(true);expect(result.placements[0]?.bedAssignments).toEqual([]);expect(result.placements[0]?.heldBedIds).toHaveLength(3);expect(result.unassignedMemberIds).toEqual([]);
    c.reservation.mode='PERSON';expect(findRosterOverlapWarnings(c,facts)).toEqual([]);
  });
});

it('[RES-03][INV-C] replacement releases only its own reserved person holds and respects card guards', () => {
  const c=context();const old={id:id(700),reservationId:c.reservation.id,reservationReference:'SYN',roomId:id(15),during,status:'RESERVED' as const,allocationMode:'SHARED' as const,gender:'MALE' as const,bedAssignments:[{memberId:id(1),personId:id(501),bedId:id(1500)}],heldBedIds:[id(1500)],hasUnreturnedCards:false};
  c.stays=[old]; c.personHolds=[{personId:id(501),memberId:id(1),stayId:old.id,reservationId:c.reservation.id,reservationReference:'SYN',during}];
  expect(validateAllocation(c,[{...row(16,[1]),stayId:old.id}]).allowed).toBe(true);
  expect(validateAllocation(c,[row(16,[1])]).allowed).toBe(true);
  c.stays=[{...old,hasUnreturnedCards:true}];expect(validateAllocation(c,[{...row(16,[1]),stayId:old.id}]).issues.some(i=>i.code==='CARD_RETURN_REQUIRED')).toBe(true);
  c.stays=[{...old,reservationId:id(991)}];expect(validateAllocation(c,[{...row(16,[1]),stayId:old.id}]).allowed).toBe(false);
});
it('[RES-04][RES-05] cancelled and partially cancelled orders must restore before allocating', () => {
  for(const status of ['CANCELLED','PARTIALLY_CANCELLED'] as const){const c=context();c.reservation.status=status;expect(validateAllocation(c,[row(10,[1])]).issues.some(i=>i.code==='RESERVATION_STATE_CONFLICT')).toBe(true);}
});
it('[ALLOC-02][ALLOC-06] recommendation can use smaller free rooms when the largest room is closed', () => {
  const c=context(4); c.rooms=[{...room(14,4),closures:[{during,reason:'合成维修'}]},room(15,2),room(16,2)];
  const result=generateAllocationProposal(c,{expectedVersion:1,strategy:'RECOMMENDED',memberIds:[id(1),id(2),id(3),id(4)],during,preferredRoomTypeId:null,preferredTags:[]});
  expect(result.allowed).toBe(true);expect(result.placements.map(p=>p.bedAssignments.length)).toEqual([2,2]);expect(result.unassignedMemberIds).toEqual([]);
});
it('[ALLOC-06] preferred room type ranks before waste and preferred tags resolve equal waste without imposing a restriction', () => {
  const c=context(2);c.rooms=[{...room(15,2),roomTypeId:id(902)},{...room(16,3),roomTypeId:id(901)},{...room(17,3),roomTypeId:id(901),tags:['双床']}];
  const result=generateAllocationProposal(c,{expectedVersion:1,strategy:'ALL_TOGETHER',memberIds:[id(1),id(2)],during,preferredRoomTypeId:id(901),preferredTags:['双床']});
  expect(result.placements[0]?.roomId).toBe(id(17));
  const missingPreference=generateAllocationProposal(c,{expectedVersion:1,strategy:'ALL_TOGETHER',memberIds:[id(1),id(2)],during,preferredRoomTypeId:id(903),preferredTags:['不存在的偏好']});
  expect(missingPreference.allowed).toBe(true);expect(missingPreference.placements[0]?.roomId).toBe(id(15));
});
it('[ALLOC-04][ALLOC-06] one suggested room defaults exclusive before selection rather than invalidating a shared candidate afterward', () => {
  const c=context(1);c.rooms=[room(15,2),room(16,2)];c.stays=[{id:id(700),reservationId:id(701),reservationReference:'SYN',roomId:id(15),during,status:'RESERVED',allocationMode:'SHARED',gender:'MALE',bedAssignments:[],heldBedIds:[id(1500)],hasUnreturnedCards:false}];
  const result=generateAllocationProposal(c,{expectedVersion:1,strategy:'GROUP_SIZE',groupSize:2,memberIds:[id(1)],during,preferredRoomTypeId:null,preferredTags:[]});
  expect(result.allowed).toBe(true);expect(result.placements[0]?.roomId).toBe(id(16));expect(result.placements[0]?.allocationMode).toBe('EXCLUSIVE');
});
it('[ALLOC-02][INV-D] empty, reversed, out-of-member and stale-version plans are rejected, adjacent own stays remain independent', () => {
  const c=context(1);c.members=[{...c.members[0]!,during:{from:'2026-10-04',to:'2026-10-05'}}];
  expect(validateAllocation(c,[row(10,[1])]).issues.some(i=>i.code==='DATE_OUTSIDE_RESERVATION')).toBe(true);
  for(const during of [{from:'2026-10-03',to:'2026-10-03'},{from:'2026-10-05',to:'2026-10-03'},{from:'2026-02-30',to:'2026-10-03'}]) expect(validateAllocation(context(1),[{...row(10,[1]),during}]).allowed).toBe(false);
  expect(validateAllocation(context(1),[{...row(10,[1]),roomVersion:2}]).issues[0]?.code).toBe('STALE_VERSION');
});
it('[RES-01][INV-C][INV-J] C2 warnings cover both cross-mode directions and overlapping courses, but not adjacency or inactive members', () => {
  const c=context(1);const fact={personId:id(501),reservationId:id(701),reservationReference:'SYN-COURSE',mode:'ROOM_BLOCK' as const,during};
  expect(findRosterOverlapWarnings(c,[fact,fact])).toHaveLength(1);
  c.reservation.mode='ROOM_BLOCK';expect(findRosterOverlapWarnings(c,[fact])).toHaveLength(1);
  expect(findRosterOverlapWarnings(c,[{...fact,during:{from:'2026-10-05',to:'2026-10-07'}}])).toEqual([]);
  c.members=[{...c.members[0]!,status:'CANCELLED'}];expect(findRosterOverlapWarnings(c,[fact])).toEqual([]);
});

it('[RES-03][ALLOC-05] a complete target plan may merge two reserved stays and omitting a row returns its members to unassigned', () => {
  const c=context();c.stays=[1,2].map(n=>({id:id(700+n),reservationId:c.reservation.id,reservationReference:'SYN',roomId:id(14+n),during,status:'RESERVED',allocationMode:'SHARED',gender:'MALE',bedAssignments:[{memberId:id(n),personId:id(500+n),bedId:id((14+n)*100)}],heldBedIds:[id((14+n)*100)],hasUnreturnedCards:false}));
  c.personHolds=c.stays.flatMap(stay=>stay.bedAssignments.map(a=>({personId:a.personId,memberId:a.memberId,stayId:stay.id,reservationId:c.reservation.id,reservationReference:'SYN',during})));
  const merged=validateAllocation(c,[row(15,[1,2])]);expect(merged.allowed).toBe(true);expect(merged.placements).toHaveLength(1);expect(merged.unassignedMemberIds).toEqual([id(3)]);
  const omitted=validateAllocation(c,[row(15,[1])]);expect(omitted.allowed).toBe(true);expect(omitted.unassignedMemberIds).toEqual([id(2),id(3)]);
  expect(validateAllocation(c,[]).unassignedMemberIds).toEqual([id(1),id(2),id(3)]);
  c.stays=[{...c.stays[0]!,hasUnreturnedCards:true},c.stays[1]!];expect(validateAllocation(c,[row(16,[2])]).issues.some(i=>i.code==='CARD_RETURN_REQUIRED')).toBe(true);
});

it('[RES-03][ALLOC-05] A1 keeps an unchanged card-bearing row and its non-first bed while another row changes', () => {
  const c=context(2),preserved={id:id(700),reservationId:c.reservation.id,reservationReference:'SYN',roomId:id(15),during,status:'RESERVED' as const,allocationMode:'SHARED' as const,gender:'MALE' as const,bedAssignments:[{memberId:id(1),personId:id(501),bedId:id(1501)}],heldBedIds:[id(1501)],hasUnreturnedCards:true};
  c.stays=[preserved];c.personHolds=[{personId:id(501),memberId:id(1),stayId:preserved.id,reservationId:c.reservation.id,reservationReference:'SYN',during}];
  const result=validateAllocation(c,[row(15,[2]),{...row(15,[1]),clientId:id(301),stayId:preserved.id}]);
  expect(result.allowed).toBe(true);expect(result.placements.find(p=>p.stayId===preserved.id)?.bedAssignments).toEqual(preserved.bedAssignments);
  expect(result.placements.find(p=>!p.stayId)?.heldBedIds).toEqual([id(1500)]);
});
it('[RES-03][INV-A] A1 cannot ignore another reserved card-bearing row omitted from the complete plan', () => {
  const c=context(2);c.stays=[{id:id(700),reservationId:c.reservation.id,reservationReference:'SYN',roomId:id(15),during,status:'RESERVED',allocationMode:'SHARED',gender:'MALE',bedAssignments:[{memberId:id(1),personId:id(501),bedId:id(1500)}],heldBedIds:[id(1500)],hasUnreturnedCards:false},{id:id(701),reservationId:c.reservation.id,reservationReference:'SYN',roomId:id(16),during,status:'RESERVED',allocationMode:'SHARED',gender:'MALE',bedAssignments:[{memberId:id(2),personId:id(502),bedId:id(1600)}],heldBedIds:[id(1600)],hasUnreturnedCards:true}];
  expect(validateAllocation(c,[{...row(15,[1]),stayId:id(700)}]).issues.some(i=>i.code==='CARD_RETURN_REQUIRED')).toBe(true);
});


describe('STAY-02 STAY-04 ALLOC-05 completed member projection', () => {
  const member={id:id(1),during};
  const fact={id:id(701),memberId:id(1),active:false,releaseKind:'CHECKED_OUT',previousOccupantId:null,originalDuring:during};
  it('STAY-02 ALLOC-05 covers the current plan without inventing extra days and permits a later expanded plan',()=>{
    expect(completedAllocationMemberIds([member],[fact])).toEqual([member.id]);
    expect(completedAllocationMemberIds([{...member,during:{...during,to:'2026-10-06'}}],[fact])).toEqual([]);
    expect(completedAllocationMemberIds([member],[{...fact,originalDuring:null}])).toEqual([]);
    expect(completedAllocationMemberIds([member],[{...fact,originalDuring:{from:during.from,to:during.from}}])).toEqual([]);
    expect(completedAllocationMemberIds([member],[{...fact,releaseKind:'NO_SHOW'}])).toEqual([member.id]);
  });
  it('STAY-04 STAY-09 same-day A to B to C completion includes moved predecessors but never moved or unused alone',()=>{
    const a={...fact,releaseKind:'MOVED'},b={...fact,id:id(702),previousOccupantId:a.id,releaseKind:'MOVED',originalDuring:{from:'2026-10-04',to:during.to}},c={...fact,id:id(703),previousOccupantId:id(702),originalDuring:{from:'2026-10-04',to:during.to}};
    expect(completedAllocationMemberIds([member],[a,b,c])).toEqual([member.id]);
    expect(completedAllocationMemberIds([member],[a,b])).toEqual([]);
    expect(completedAllocationMemberIds([member],[a,b,{...c,releaseKind:'UNUSED'}])).toEqual([]);
    expect(completedAllocationMemberIds([member],[{...a,memberId:id(2)},b,c])).toEqual([]);
    expect(completedAllocationMemberIds([member],[a,{...b,active:true},c])).toEqual([]);
  });
  it('STAY-02 INV-D combines adjacent completed ranges but never bridges a real gap',()=>{
    const half={...fact,originalDuring:{from:during.from,to:'2026-10-04'}},other={...fact,id:id(702),originalDuring:{from:'2026-10-04',to:during.to}};
    expect(completedAllocationMemberIds([member],[half,other])).toEqual([member.id]);
    expect(completedAllocationMemberIds([{...member,during:{from:'2026-10-01',to:'2026-10-06'}}],[{...half,originalDuring:{from:'2026-10-01',to:'2026-10-03'}},{...other,originalDuring:{from:'2026-10-04',to:'2026-10-06'}}])).toEqual([]);
  });
  it('STAY-02 ALLOC-05 completed is a default suggestion signal and does not prohibit an explicit placement',()=>{
    const c=context(2);c.members=c.members.map((m,i)=>({...m,completed:i===0}));
    expect(validateAllocation(c,[]).unassignedMemberIds).toEqual([id(2)]);
    expect(validateAllocation(c,[row(15,[1,2])]).allowed).toBe(true);
    const request={expectedVersion:1,memberIds:[id(1),id(2)],during,preferredRoomTypeId:null,preferredTags:[],strategy:'EACH_PERSON' as const};
    expect(generateAllocationProposal(c,request).placements.flatMap(p=>p.bedAssignments.map(a=>a.memberId))).toEqual([id(2)]);
    const done=generateAllocationProposal(c,{...request,memberIds:[id(1)]});expect(done.allowed).toBe(true);expect(done.placements).toEqual([]);
  });
});


it('STAY-03 STAY-02 closure plan includes an in-stay extension, while later roster extension remains unassigned',()=>{
 const old={from:'2026-10-03',to:'2026-10-04'},extended={from:'2026-10-03',to:'2026-10-06'};
 const fact={id:id(701),memberId:id(1),active:false,releaseKind:'CHECKED_OUT',previousOccupantId:null,originalDuring:old,closedPlannedDuring:extended};
 expect(completedAllocationMemberIds([{id:id(1),during:extended}],[fact])).toEqual([id(1)]);
 expect(completedAllocationMemberIds([{id:id(1),during:{...extended,to:'2026-10-07'}}],[fact])).toEqual([]);
 const shortened={...fact,originalDuring:extended,closedPlannedDuring:old};
 expect(completedAllocationMemberIds([{id:id(1),during:extended}],[shortened])).toEqual([]);
});
