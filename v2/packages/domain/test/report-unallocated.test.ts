import { expect, it } from 'vitest';
import { buildDashboardReport, type ReportFacts } from '../src/reports.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const today='2026-10-04',during={from:today,to:'2026-10-06'};
const pending=(n:number,personId:string|null=id(n),assignedElsewhere=false)=>({reservationId:id(100+n),reservationReference:`SYNTHETIC-${n}`,source:'TEAM' as const,teamCategoryId:null,teamCategoryNameSnapshot:null,personId,during,assignedElsewhere});
const empty:ReportFacts={asOf:`${today}T12:00:00+08:00`,rooms:[],stays:[],occupants:[]};
it('RPT-01 zero inventory still counts unallocated PERSON arrivals, deduplicates orders and preserves every safe order link',()=>{
 const f={...empty,unallocatedArrivals:[pending(1),pending(2,id(1))]},r=buildDashboardReport(f,{date:today});
 expect(r.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(1);expect(r.metrics.PEOPLE_PENDING_DEPARTURE.value).toBe(0);
 expect(r.details.find(d=>d.metric==='PEOPLE_PENDING_ARRIVAL')).toMatchObject({roomId:null,roomNumber:'待分房',stayIds:[],occupantIds:[],personId:id(1),reservationLinks:[{id:id(101),reference:'SYNTHETIC-1'},{id:id(102),reference:'SYNTHETIC-2'}]});
 expect(r.roomOccupancy).toMatchObject({totalRooms:0,ratio:null});
});
it('RPT-01 building pending excludes unallocated people and unknown orders; side count excludes people already allocated elsewhere',()=>{
 const f={...empty,unallocatedArrivals:[pending(1),pending(2,id(2),true),pending(3,null)]};
 const all=buildDashboardReport(f,{date:today}),selected=buildDashboardReport(f,{date:today,buildingId:id(800)});
 expect(all.metrics.PEOPLE_PENDING_ARRIVAL).toMatchObject({value:null,knownValue:2,unknownCount:1});
 expect(selected.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(0);
 expect(selected).toMatchObject({unallocatedPendingArrivals:{value:null,knownValue:1,unknownCount:1}});
 for(const date of ['2026-10-03','2026-10-05'])expect(buildDashboardReport(f,{date}).metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(0);
});
it('RPT-01 assigned and unallocated same person merge once but retain both orders and true null room',()=>{
 const room={id:id(200),number:'101',buildingId:id(800),floorId:id(801),kind:'GUEST' as const,bedCount:1,archived:false,facts:{kind:'GUEST' as const,bedCount:1,closures:[],occupancies:[],reservations:[],cleaning:[],verificationReasons:[]}};
 const stay={stayId:id(300),reservationId:id(900),reservationReference:'SYNTHETIC-900',source:'TEAM' as const,mode:'PERSON' as const,teamCategoryId:null,teamCategoryNameSnapshot:null,roomId:room.id,roomNumber:room.number,exclusive:true,active:true,status:'RESERVED',during,actualCheckInAt:null,actualCheckOutAt:null,capacityRetained:false,previousStayId:null};
 const occupant={id:id(400),stayId:stay.stayId,memberId:id(500),personId:id(1),bedId:id(600),during,actualCheckInAt:null,actualCheckOutAt:null,active:true,releaseKind:null,previousOccupantId:null};
 const f={...empty,rooms:[room],stays:[stay],occupants:[occupant],unallocatedArrivals:[pending(1,id(1),true)]};
 const all=buildDashboardReport(f,{date:today}),building=buildDashboardReport(f,{date:today,buildingId:room.buildingId});
 expect(all.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(1);expect(building.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(1);
 expect(all.details.find(d=>d.metric==='PEOPLE_PENDING_ARRIVAL')).toMatchObject({roomId:null,roomNumber:'待分房',stayIds:[stay.stayId],reservationLinks:expect.arrayContaining([{id:id(101),reference:'SYNTHETIC-1'},{id:id(900),reference:'SYNTHETIC-900'}])});
 expect(building).toMatchObject({unallocatedPendingArrivals:{value:0,knownValue:0,unknownCount:0}});
 const unarrived={...f,stays:[{...stay,during:{from:'2026-10-01',to:today}}],occupants:[{...occupant,during:{from:'2026-10-01',to:today}}]};
 expect(buildDashboardReport(unarrived,{date:today}).metrics.PEOPLE_PENDING_DEPARTURE.value).toBe(0);
});
