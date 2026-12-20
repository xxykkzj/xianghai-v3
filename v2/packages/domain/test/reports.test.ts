import { describe, expect, it } from 'vitest';
import { buildDashboardReport, buildUsageReport, type ReportFacts, type ReportStayFact, type ReportOccupantFact } from '../src/reports.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const range={from:'2026-10-01',to:'2026-10-05'};
const stay=(n=1,patch:Partial<ReportStayFact>={}):ReportStayFact=>({stayId:id(n),reservationId:id(100),reservationReference:'SYNTHETIC-ONE',source:'FRONT_DESK',mode:'PERSON',teamCategoryId:null,teamCategoryNameSnapshot:null,roomId:id(200),roomNumber:'101',exclusive:false,active:true,status:'IN_HOUSE',during:range,actualCheckInAt:'2026-10-01T08:00:00+08:00',actualCheckOutAt:null,capacityRetained:false,previousStayId:null,...patch});
const person=(n=1,patch:Partial<ReportOccupantFact>={}):ReportOccupantFact=>({id:id(300+n),stayId:id(1),memberId:id(400+n),personId:id(500+n),bedId:id(600+n),during:range,actualCheckInAt:'2026-10-01T08:00:00+08:00',actualCheckOutAt:null,active:true,releaseKind:null,previousOccupantId:null,...patch});
type MutableFacts={asOf:string;rooms:ReportFacts['rooms'][number][];stays:ReportStayFact[];occupants:ReportOccupantFact[]};
const facts=():MutableFacts=>({asOf:'2026-10-03T12:00:00+08:00',rooms:[{id:id(200),number:'101',buildingId:id(800),floorId:id(801),kind:'GUEST',bedCount:4,archived:false,facts:{kind:'GUEST',bedCount:4,closures:[],occupancies:[],reservations:[],cleaning:[],verificationReasons:[]}}],stays:[stay()],occupants:[person()]});
const query={...range,groupBy:'NONE' as const};
describe('RPT-01 RPT-02 RPT-04 INV-J safe lodging statistics',()=>{
 it('RPT-02 deduplicates stable person IDs across segments, never names or held capacity',()=>{const f=facts();f.occupants.push(person(2,{personId:id(501)}),person(3));const r=buildDashboardReport(f,{date:'2026-10-03'});expect(r.metrics.PEOPLE_CURRENT.value).toBe(2);expect(r.metrics.BEDS_OCCUPIED.value).toBe(3);});
 it('RPT-04 clips actual nights, moves do not inflate person nights or visits and preserves physical room nights',()=>{const f=facts();f.stays=[stay(1,{active:false,status:'MOVED',actualCheckOutAt:'2026-10-02T10:00:00+08:00'}),stay(2,{roomId:id(201),roomNumber:'102',previousStayId:id(1),actualCheckInAt:'2026-10-02T10:00:00+08:00'})];f.occupants=[person(1,{active:false,releaseKind:'MOVED',actualCheckOutAt:'2026-10-02T10:00:00+08:00'}),person(2,{stayId:id(2),personId:id(501),previousOccupantId:id(301),actualCheckInAt:'2026-10-02T10:00:00+08:00'})];const r=buildUsageReport(f,query);expect(r.metrics.PERSON_VISITS.value).toBe(1);expect(r.metrics.PERSON_NIGHTS.value).toBe(2);expect(r.metrics.ROOM_NIGHTS.value).toBe(2);expect(buildDashboardReport(f,{date:'2026-10-02'}).metrics.PEOPLE_ARRIVING.value).toBe(0);expect(buildDashboardReport(f,{date:'2026-10-02'}).metrics.PEOPLE_DEPARTING.value).toBe(0);});
 it('RPT-02 INV-J keeps ROOM_BLOCK unknown alongside known subtotals without roster estimates',()=>{const f=facts();f.stays.push(stay(2,{mode:'ROOM_BLOCK',roomId:id(201),roomNumber:'102',source:'TEAM'}));const r=buildUsageReport(f,query);expect(r.metrics.PERSON_NIGHTS).toMatchObject({value:null,knownValue:2,unknownCount:2});expect(r.metrics.ROOM_NIGHTS.value).toBe(4);expect(r.details.filter(d=>d.amount===null).every(d=>d.unknownReason?.includes('未登记'))).toBe(true);});
 it('RPT-04 counts zero-night visits but excludes UNUSED corrections and future actual timestamps',()=>{const f=facts();f.stays=[stay(1,{active:false,status:'CHECKED_OUT',actualCheckOutAt:'2026-10-01T09:00:00+08:00'})];f.occupants=[person(1,{active:false,actualCheckOutAt:'2026-10-01T09:00:00+08:00'}),person(2,{releaseKind:'UNUSED'}),person(3,{actualCheckInAt:'2026-10-04T08:00:00+08:00'})];const r=buildUsageReport(f,query);expect(r.metrics.PERSON_VISITS.value).toBe(1);expect(r.metrics.PERSON_NIGHTS.value).toBe(0);expect(r.metrics.ROOM_NIGHTS.value).toBe(0);});
 it('RPT-01 keeps past actual day-end and future planned projections distinct; overdue starts after departure date',()=>{const f=facts();f.stays[0]!.during={from:'2026-10-01',to:'2026-10-03'};f.occupants[0]!.during={from:'2026-10-01',to:'2026-10-03'};expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.PEOPLE_OVERDUE.value).toBe(0);f.asOf='2026-10-04T12:00:00+08:00';expect(buildDashboardReport(f,{date:'2026-10-04'}).metrics.PEOPLE_OVERDUE.value).toBe(1);expect(buildDashboardReport(f,{date:'2026-10-05'})).toMatchObject({temporalBasis:'PLANNED',metrics:{PEOPLE_CURRENT:{value:0}}});expect(buildDashboardReport(f,{date:'2026-10-02'}).temporalBasis).toBe('ACTUAL_DAY_END');});
 it('RPT-01 reuses closure, maintenance, cleaning and verification precedence; utilities do not add rooms/beds',()=>{const f=facts();f.rooms[0]!.facts.maintenance=[{from:'2026-10-02T00:00:00+08:00',releasedAt:null}];f.rooms[0]!.facts.verificationReasons=[{code:'CHECK',message:'待核对。'}];f.rooms.push({...f.rooms[0]!,id:id(202),kind:'UTILITY',bedCount:0,facts:{...f.rooms[0]!.facts,kind:'UTILITY',bedCount:0}});const r=buildDashboardReport(f,{date:'2026-10-03'});expect(r.metrics.ROOMS_TOTAL.value).toBe(1);expect(r.metrics.ROOMS_CLOSED.value).toBe(1);expect(r.metrics.ROOMS_NEEDS_VERIFICATION.value).toBe(1);expect(r.metrics.PEOPLE_CURRENT.value).toBe(1);expect(r.metrics.BEDS_AVAILABLE.value).toBe(0);});
 it('RPT-04 groups canonical units once, category snapshots retained, same day shared room deduplicated',()=>{const f=facts();f.stays.push(stay(2,{reservationId:id(101),source:'TEAM',teamCategoryId:id(900),teamCategoryNameSnapshot:'合成旧类别'}));f.occupants.push(person(2,{stayId:id(2)}));const r=buildUsageReport(f,{...query,groupBy:'SOURCE'});expect(r.metrics.ROOM_NIGHTS.value).toBe(2);expect(r.metrics.PERSON_NIGHTS.value).toBe(4);for(const key of ['PERSON_VISITS','PERSON_NIGHTS','ROOM_NIGHTS'] as const)expect(r.groups.reduce((s,g)=>s+g.metrics[key].knownValue,0)).toBe(r.metrics[key].knownValue);});
 it('RPT-01 counts future people uniquely across seven dates but preserves daily drilldowns',()=>{const f=facts();const r=buildDashboardReport(f,{date:'2026-10-03'});expect(r.future).toHaveLength(7);expect(r.future[0]!.people.value).toBe(1);expect(r.metrics.PEOPLE_FUTURE.value).toBe(1);});
 it('RPT-04 rejects malformed or unbounded intervals and preserves inputs',()=>{const f=facts(),copy=structuredClone(f);expect(()=>buildUsageReport(f,{from:'2026-01-01',to:'2028-01-01',groupBy:'NONE'})).toThrow();buildUsageReport(f,query);expect(f).toEqual(copy);});
});
describe('RPT-01 RPT-04 exact drilldown associations',()=>{
 it('RPT-01 keeps seven-day totals distinct from each daily detail and reports physical occupancy under closure',()=>{const f=facts();f.rooms[0]!.facts.closures=[{from:'2026-10-01',to:'2026-10-05',active:true}];const r=buildDashboardReport(f,{date:'2026-10-02'});expect(r.future[0]!.details.filter(d=>d.amount!==null).reduce((n,d)=>n+d.amount!,0)).toBe(r.future[0]!.people.value);expect(r.roomOccupancy).toMatchObject({occupiedRooms:1,totalRooms:1,ratio:1});expect(r.metrics.ROOMS_IN_HOUSE.value).toBe(0);});
 it('RPT-01 distinguishes maintenance from unrelated closure and counts the actual unresolved maintenance after plan expiry',()=>{const f=facts();f.rooms[0]!.facts.closures=[{from:'2026-10-01',to:'2026-10-05',active:true}];expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.ROOMS_MAINTENANCE.value).toBe(0);f.rooms[0]!.facts.maintenance=[{from:'2026-10-01T00:00:00+08:00',releasedAt:null}];expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.ROOMS_MAINTENANCE.value).toBe(1);});
 it('RPT-04 returns exact group detail keys instead of asking clients to reconstruct attribution',()=>{const r=buildUsageReport(facts(),query);expect(r.groups[0]!.detailKeys.sort()).toEqual(r.details.map(d=>d.key).sort());});
});
describe('RPT-01 RPT-02 RPT-04 Beijing edge and provenance guards',()=>{
 it('RPT-01 uses Beijing midnight and exact instant checkout for today, day-end for history',()=>{const f=facts();f.asOf='2026-10-02T16:00:00Z';f.occupants[0]!.actualCheckOutAt='2026-10-02T16:00:00Z';f.occupants[0]!.active=false;expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.PEOPLE_CURRENT.value).toBe(0);expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.PEOPLE_DEPARTING.value).toBe(1);expect(buildDashboardReport(f,{date:'2026-10-02'}).metrics.PEOPLE_CURRENT.value).toBe(1);});
 it('RPT-04 preserves real lodging history after archival or conversion to utility while excluding current inventory',()=>{const f=facts();f.rooms[0]!.archived=true;expect(buildUsageReport(f,query).metrics.ROOM_NIGHTS.value).toBe(2);expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.ROOMS_TOTAL.value).toBe(0);f.rooms[0]!.kind='UTILITY';expect(buildUsageReport(f,query).metrics.ROOM_NIGHTS.value).toBe(2);});
 it('RPT-01 leaves a zero-room occupancy denominator unknown instead of dividing by zero',()=>{const f=facts();f.rooms=[];expect(buildDashboardReport(f,{date:'2026-10-03'}).roomOccupancy).toMatchObject({occupiedRooms:0,totalRooms:0,ratio:null});});
 it('RPT-04 assigns shared physical room nights to a mixed-source group with every contributing stay retained',()=>{const f=facts();f.stays.push(stay(2,{source:'TEAM',reservationId:id(101)}));f.occupants.push(person(2,{stayId:id(2)}));const r=buildUsageReport(f,{...query,groupBy:'SOURCE'});expect(r.groups.find(g=>g.key==='MIXED')?.metrics.ROOM_NIGHTS.value).toBe(2);expect(r.details.filter(d=>d.metric==='ROOM_NIGHTS').every(d=>d.stayIds.length===2&&d.reservationId===null)).toBe(true);});
 it('RPT-02 excludes completed occupants from tonight and never treats retained exclusive capacity as people',()=>{const f=facts();f.occupants[0]!.active=false;f.occupants[0]!.actualCheckOutAt='2026-10-03T10:00:00+08:00';f.stays[0]!.capacityRetained=true;f.stays[0]!.status='RESERVED';expect(buildDashboardReport(f,{date:'2026-10-03'}).metrics.PEOPLE_TONIGHT.value).toBe(0);});
});
it('RPT-01 projects an already arrived stay only through its finite plan without marking its future room available',()=>{const f=facts();const r=buildDashboardReport(f,{date:'2026-10-04'});expect(r.metrics.ROOMS_IN_HOUSE.value).toBe(1);expect(r.metrics.BEDS_AVAILABLE.value).toBe(3);expect(buildDashboardReport(f,{date:'2026-10-05'}).metrics.ROOMS_IN_HOUSE.value).toBe(0);});
it('RPT-04 keeps two genuinely unclassified orders in the unclassified group, not a fabricated mixed category',()=>{const f=facts();f.stays.push(stay(2,{reservationId:id(101)}));f.occupants.push(person(2,{stayId:id(2)}));const r=buildUsageReport(f,{...query,groupBy:'TEAM_CATEGORY'});expect(r.groups.map(group=>group.key)).toEqual(['UNCATEGORIZED']);});
describe('RPT-04 bounded fact traversal and canonical cross-source attribution',()=>{
 it('RPT-04 scans occupant ownership linearly across many stays instead of rescanning the full input per stay',()=>{
  const f=facts();let ownershipReads=0;
  f.stays=Array.from({length:200},(_,index)=>stay(index+1,{actualCheckOutAt:'2026-10-01T09:00:00+08:00'}));
  f.occupants=Array.from({length:1000},(_,index)=>{const occupant=person(index+1,{actualCheckOutAt:'2026-10-01T09:00:00+08:00'});Object.defineProperty(occupant,'stayId',{get(){ownershipReads++;return id(index%200+1);},enumerable:true});return occupant;});
  const report=buildUsageReport(f,query);
  expect(report.metrics.PERSON_VISITS.value).toBe(1000);expect(report.metrics.PERSON_NIGHTS.value).toBe(0);
  expect(ownershipReads).toBeLessThanOrEqual(f.occupants.length*3);
 });
 it('RPT-04 keeps one global person-night across source orders and partitions exactly those keys into mixed-source attribution',()=>{
  const f=facts();f.stays=[stay(9,{source:'DINGTALK',reservationId:id(101),actualCheckInAt:'2026-10-01T22:00:00+08:00',actualCheckOutAt:'2026-10-02T01:00:00+08:00'}),stay(2,{source:'FRONT_DESK',reservationId:id(102),roomId:id(201),roomNumber:'102',actualCheckInAt:'2026-10-01T02:00:00+08:00',actualCheckOutAt:'2026-10-02T03:00:00+08:00'})];
  // Defensive reconciliation of externally supplied overlapping historical facts;
  f.occupants=f.stays.map((s,index)=>person(index+1,{stayId:s.stayId,personId:id(501),actualCheckInAt:s.actualCheckInAt,actualCheckOutAt:s.actualCheckOutAt}));
  for(const groupBy of ['SOURCE','TEAM_CATEGORY'] as const){
   const report=buildUsageReport(f,{...query,groupBy});expect(report.metrics.PERSON_VISITS.value).toBe(2);expect(report.metrics.PERSON_NIGHTS.value).toBe(1);
   const keys=report.groups.flatMap(group=>group.detailKeys);expect(keys.length).toBe(new Set(keys).size);expect(keys.sort()).toEqual(report.details.map(detail=>detail.key).sort());
   for(const metric of ['PERSON_VISITS','PERSON_NIGHTS','ROOM_NIGHTS'] as const)expect(report.groups.reduce((sum,group)=>sum+group.metrics[metric].knownValue,0)).toBe(report.metrics[metric].knownValue);
   const night=report.details.find(detail=>detail.metric==='PERSON_NIGHTS')!;expect(night.source).toBe(null);expect(night.reservationId).toBe(null);expect(night.stayIds).toEqual([id(2),id(9)]);
   if(groupBy==='SOURCE')expect(report.groups.find(group=>group.key==='MIXED')?.metrics.PERSON_NIGHTS.value).toBe(1);
   const reversed=buildUsageReport({...f,stays:[...f.stays].reverse(),occupants:[...f.occupants].reverse()},{...query,groupBy});expect(reversed.groups).toEqual(report.groups);
   const swappedStays=f.stays.map((s,index)=>({...s,stayId:id(index===0?2:9)}));const swapped=buildUsageReport({...f,stays:swappedStays,occupants:f.occupants.map((o,index)=>({...o,stayId:swappedStays[index]!.stayId}))},{...query,groupBy});expect(Object.fromEntries(swapped.groups.map(g=>[g.key,g.metrics]))).toEqual(Object.fromEntries(report.groups.map(g=>[g.key,g.metrics])));expect(swapped.details.find(d=>d.metric==='PERSON_NIGHTS')!.source).toBe(null);
  }
 });
 it('RPT-04 sequential source changes during one Beijing day do not create an extra night or a random source owner',()=>{
  const f=facts();f.stays=[stay(1,{source:'DINGTALK',actualCheckInAt:'2026-10-01T09:00:00+08:00',actualCheckOutAt:'2026-10-02T08:00:00+08:00'}),stay(2,{reservationId:id(101),source:'FRONT_DESK',roomId:id(201),roomNumber:'102',actualCheckInAt:'2026-10-02T18:00:00+08:00',actualCheckOutAt:'2026-10-03T08:00:00+08:00'})];f.occupants=f.stays.map((s,index)=>person(index+1,{stayId:s.stayId,personId:id(501),actualCheckInAt:s.actualCheckInAt,actualCheckOutAt:s.actualCheckOutAt}));
  const report=buildUsageReport(f,{...query,groupBy:'SOURCE'});expect(report.metrics.PERSON_VISITS.value).toBe(2);expect(report.metrics.PERSON_NIGHTS.value).toBe(2);expect(report.groups.find(group=>group.key==='DINGTALK')?.metrics.PERSON_NIGHTS.value).toBe(1);expect(report.groups.find(group=>group.key==='FRONT_DESK')?.metrics.PERSON_NIGHTS.value).toBe(1);
 });
});

it('RPT-04 labels source groups in Chinese without changing stable keys or canonical detail membership',()=>{
 const f=facts(),sources=['DINGTALK','FRONT_DESK','WALK_IN','TEAM'] as const;
 f.stays=sources.map((source,index)=>stay(index+1,{source,reservationId:id(100+index),roomId:id(200+index),roomNumber:String(101+index)}));
 f.occupants=f.stays.map((s,index)=>person(index+1,{stayId:s.stayId}));
 const report=buildUsageReport(f,{...query,groupBy:'SOURCE'});
 expect(Object.fromEntries(report.groups.map(group=>[group.key,group.label]))).toEqual({DINGTALK:'钉钉审批',FRONT_DESK:'前台预约',WALK_IN:'现场入住',TEAM:'团队'});
 for(const group of report.groups)expect(group.detailKeys).toEqual(report.details.filter(detail=>detail.source===group.key).map(detail=>detail.key));
 const groupedKeys=report.groups.flatMap(group=>group.detailKeys);expect(new Set(groupedKeys).size).toBe(groupedKeys.length);expect(groupedKeys.sort()).toEqual(report.details.map(detail=>detail.key).sort());
});


describe('RPT-01 RPT-02 today pending arrival and departure decisions',()=>{
 it('RPT-01 separates completed and pending people by actual event, deduplicating each person across segments',()=>{
  const f=facts(), today='2026-10-03';
  f.stays=[stay(1,{actualCheckInAt:null,status:'RESERVED',during:{from:today,to:'2026-10-06'}}),stay(2,{actualCheckInAt:null,status:'RESERVED',during:{from:today,to:'2026-10-06'}}),stay(3,{during:{from:'2026-10-01',to:today}}),stay(4,{active:false,status:'CHECKED_OUT',actualCheckOutAt:'2026-10-03T10:00:00+08:00'})];
  f.occupants=[person(1,{actualCheckInAt:null,during:f.stays[0]!.during}),person(2,{stayId:id(2),personId:id(501),actualCheckInAt:null,during:f.stays[1]!.during}),person(3,{stayId:id(3),during:f.stays[2]!.during}),person(4,{stayId:id(3),personId:id(503),during:f.stays[2]!.during}),person(5,{stayId:id(4),active:false,actualCheckInAt:'2026-10-03T08:00:00+08:00',actualCheckOutAt:'2026-10-03T10:00:00+08:00'})];
  const r=buildDashboardReport(f,{date:today});
  expect(r.metrics.PEOPLE_PENDING_ARRIVAL).toMatchObject({value:1,knownValue:1,unknownCount:0});
  expect(r.metrics.PEOPLE_PENDING_DEPARTURE.value).toBe(1);
  expect(r.metrics.PEOPLE_ARRIVING.value).toBe(1);expect(r.metrics.PEOPLE_DEPARTING.value).toBe(1);
  expect(r.details.filter(d=>d.metric==='PEOPLE_PENDING_ARRIVAL')).toMatchObject([{personId:id(501),stayIds:[id(1),id(2)],occupantIds:[id(301),id(302)]}]);
  expect(r.details.find(d=>d.metric==='PEOPLE_PENDING_DEPARTURE')?.occupantIds).toEqual([id(303),id(304)]);
 });
 it('RPT-01 RPT-02 keeps unknown pending ROOM_BLOCK with an actual unreturned departure at its exclusive end',()=>{
  const f=facts();f.occupants=[];f.stays=[stay(1,{mode:'ROOM_BLOCK',status:'RESERVED',actualCheckInAt:null,during:{from:'2026-10-03',to:'2026-10-04'}}),stay(2,{mode:'ROOM_BLOCK',status:'IN_HOUSE',actualCheckInAt:'2026-10-01T08:00:00+08:00',during:{from:'2026-10-01',to:'2026-10-03'}})];
  const r=buildDashboardReport(f,{date:'2026-10-03'});
  for(const metric of ['PEOPLE_PENDING_ARRIVAL','PEOPLE_PENDING_DEPARTURE'] as const){expect(r.metrics[metric]).toMatchObject({value:null,knownValue:0,unknownCount:1});expect(r.details.find(d=>d.metric===metric)).toMatchObject({amount:null,personId:null,unknownReason:expect.stringContaining('未登记')});}
  expect(r.metrics.PEOPLE_CURRENT.value).toBe(null);expect(r.metrics.PEOPLE_ARRIVING.value).toBe(0);expect(r.metrics.PEOPLE_DEPARTING.value).toBe(0);
 });
 it('RPT-01 keeps exact Beijing dates, excludes cancelled or UNUSED and move arrivals, and leaves historical/future basis unchanged',()=>{
  const f=facts();f.asOf='2026-10-02T16:00:00Z';f.occupants=[person(1,{actualCheckInAt:null,during:{from:'2026-10-03',to:'2026-10-04'}}),person(2,{actualCheckInAt:null,during:{from:'2026-10-02',to:'2026-10-03'},active:false}),person(3,{actualCheckInAt:null,during:{from:'2026-10-03',to:'2026-10-04'},releaseKind:'UNUSED'}),person(4,{actualCheckInAt:null,during:{from:'2026-10-03',to:'2026-10-04'},previousOccupantId:id(999)}),person(5,{during:{from:'2026-10-01',to:'2026-10-03'},actualCheckOutAt:f.asOf,active:false}),person(6,{actualCheckInAt:null,during:{from:'2026-10-04',to:'2026-10-05'}})];
  const now=buildDashboardReport(f,{date:'2026-10-03'});expect(now.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(1);expect(now.metrics.PEOPLE_PENDING_DEPARTURE.value).toBe(0);expect(now.metrics.PEOPLE_DEPARTING.value).toBe(1);
  for(const date of ['2026-10-02','2026-10-04']){const r=buildDashboardReport(f,{date});expect(r.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(0);expect(r.metrics.PEOPLE_PENDING_DEPARTURE.value).toBe(0);expect(r.details.some(d=>d.metric.startsWith('PEOPLE_PENDING_'))).toBe(false);}
  expect(buildDashboardReport(f,{date:'2026-10-04'}).metrics.PEOPLE_ARRIVING.value).toBe(1);
 });
});
