import { ReportQuerySchema, ReportRangeQuerySchema, REPORT_DASHBOARD_METRICS, REPORT_USAGE_METRICS, type DashboardReportResponse, type ReportQuery, type ReportRangeQuery, type UsageReportResponse, type ReportDetail, type ReportValue, type ReportMetric } from '@hms/contracts';
import { businessDateAt, parseBusinessDate } from './business-date.js';
import { deriveRoomState } from './room-state.js';
import type { RoomStateFacts, DateRange } from './room-state.js';
export interface ReportRoomFact {id:string;number:string;buildingId:string;floorId:string;kind:'GUEST'|'UTILITY';bedCount:number;archived:boolean;facts:RoomStateFacts;maintenanceClosures?:readonly(DateRange&{active:boolean})[]}
export interface ReportStayFact {stayId:string;reservationId:string;reservationReference:string;source:'DINGTALK'|'FRONT_DESK'|'WALK_IN'|'TEAM';mode:'PERSON'|'ROOM_BLOCK';teamCategoryId:string|null;teamCategoryNameSnapshot:string|null;roomId:string;roomNumber:string;exclusive:boolean;active:boolean;status:string;during:DateRange;actualCheckInAt:string|null;actualCheckOutAt:string|null;capacityRetained:boolean;previousStayId:string|null}
export interface ReportOccupantFact {id:string;stayId:string;memberId:string;personId:string;bedId:string;during:DateRange;actualCheckInAt:string|null;actualCheckOutAt:string|null;active:boolean;releaseKind:string|null;previousOccupantId:string|null}
export interface ReportUnallocatedArrivalFact {reservationId:string;reservationReference:string;source:ReportStayFact['source'];teamCategoryId:string|null;teamCategoryNameSnapshot:string|null;personId:string|null;during:DateRange;assignedElsewhere:boolean}
export interface ReportFacts {unallocatedArrivals?:readonly ReportUnallocatedArrivalFact[];asOf:string;rooms:readonly ReportRoomFact[];stays:readonly ReportStayFact[];occupants:readonly ReportOccupantFact[]}
const UNKNOWN='按房管理未登记实际人员及使用床位，不能用名单或包房容量估算。';
interface Unit {stay:ReportStayFact;occupant:ReportOccupantFact|null;personId:string|null;during:DateRange;start:string|null;end:string|null;active:boolean;previous:string|null;moved:boolean}
function units(facts:ReportFacts):Unit[] {
 businessDateAt(facts.asOf);
 const result:Unit[]=[];
 const occupantsByStay=new Map<string,ReportOccupantFact[]>();
 for(const occupant of facts.occupants){
  const stayId=occupant.stayId;
  const group=occupantsByStay.get(stayId);
  if(group)group.push(occupant);else occupantsByStay.set(stayId,[occupant]);
 }
 for(const stay of [...facts.stays].sort((a,b)=>a.stayId.localeCompare(b.stayId))){
  if(stay.status==='UNUSED')continue;
  if(stay.mode==='ROOM_BLOCK')result.push({stay,occupant:null,personId:null,during:stay.during,start:stay.actualCheckInAt,end:stay.actualCheckOutAt,active:stay.active,previous:stay.previousStayId,moved:stay.status==='MOVED'});
  else for(const occupant of (occupantsByStay.get(stay.stayId)??[]).sort((a,b)=>a.id.localeCompare(b.id))){
   if(occupant.releaseKind==='UNUSED')continue;
   result.push({stay,occupant,personId:occupant.personId,during:occupant.during,start:occupant.actualCheckInAt,end:occupant.actualCheckOutAt,active:occupant.active,previous:occupant.previousOccupantId,moved:occupant.releaseKind==='MOVED'});
  }
 }
 for(const unit of result){parseBusinessDate(unit.during.from);parseBusinessDate(unit.during.to);if(unit.start!==null)businessDateAt(unit.start);if(unit.end!==null)businessDateAt(unit.end);if(unit.start!==null&&unit.end!==null&&Date.parse(unit.start)>Date.parse(unit.end))throw new Error('统计住宿事实结束时间早于入住时间。');}
 return result;
}
function dayAfter(day:string,amount=1):string {const at=new Date(`${day}T00:00:00Z`);at.setUTCDate(at.getUTCDate()+amount);return parseBusinessDate(at.toISOString().slice(0,10));}
function contains(range:DateRange,day:string){return range.from<=day&&day<range.to;}
function atInstant(unit:Unit,at:number){return unit.start!==null&&Date.parse(unit.start)<=at&&(unit.end===null||Date.parse(unit.end)>at);}
function row(unit:Unit,metric:ReportMetric,key:string,date:string|null,amount:number|null=unit.personId===null?null:1):ReportDetail {
 const s=unit.stay;
 return {key:`${metric}:${key}`,metric,amount,unknownReason:amount===null?UNKNOWN:null,businessDate:date,personId:unit.personId,reservationId:s.reservationId,reservationReference:s.reservationReference,reservationLinks:[{id:s.reservationId,reference:s.reservationReference}],roomId:s.roomId,roomNumber:s.roomNumber,stayIds:[s.stayId],occupantIds:unit.occupant?[unit.occupant.id]:[],source:s.source,teamCategoryId:s.teamCategoryId,teamCategoryNameSnapshot:s.teamCategoryNameSnapshot};
}
function add(rows:Map<string,ReportDetail>,detail:ReportDetail){
 const previous=rows.get(detail.key);
 if(!previous){rows.set(detail.key,detail);return;}
 previous.reservationLinks=[...new Map([...(previous.reservationLinks??[]),...(detail.reservationLinks??[])].map(link=>[link.id,link])).values()].sort((a,b)=>a.id.localeCompare(b.id));
 if(detail.metric==='PEOPLE_PENDING_ARRIVAL'&&(previous.roomId===null||detail.roomId===null)){previous.roomId=null;previous.roomNumber='待分房';}
 previous.stayIds=[...new Set([...previous.stayIds,...detail.stayIds])].sort();
 previous.occupantIds=[...new Set([...previous.occupantIds,...detail.occupantIds])].sort();
 if(previous.reservationId!==detail.reservationId){previous.reservationId=null;previous.reservationReference=null;}
 if(previous.source!==detail.source)previous.source=null;
 if(previous.teamCategoryId!==detail.teamCategoryId||previous.teamCategoryNameSnapshot!==detail.teamCategoryNameSnapshot){previous.teamCategoryId=null;previous.teamCategoryNameSnapshot=null;}
}
function total(rows:readonly ReportDetail[]):ReportValue {
 const knownValue=rows.reduce((sum,item)=>sum+(item.amount??0),0),unknown=rows.filter(item=>item.amount===null);
 return {value:unknown.length===0?knownValue:null,knownValue,unknownCount:unknown.length,unknownReasons:[...new Set(unknown.flatMap(item=>item.unknownReason===null?[]:[item.unknownReason]))]};
}
function metrics<T extends ReportMetric>(keys:readonly T[],rows:readonly ReportDetail[]):Record<T,ReportValue>{return Object.fromEntries(keys.map(key=>[key,total(rows.filter(row=>row.metric===key))])) as Record<T,ReportValue>;}
function roomDetail(room:ReportRoomFact,metric:ReportMetric,date:string,amount:number):ReportDetail{return {key:`${metric}:${room.id}`,metric,amount,unknownReason:null,businessDate:date,personId:null,reservationId:null,reservationReference:null,roomId:room.id,roomNumber:room.number,stayIds:[],occupantIds:[],source:null,teamCategoryId:null,teamCategoryNameSnapshot:null};}
/** Current instant / historical day-end occupancy; explicitly separate planned forecasts. */
export function buildDashboardReport(facts:ReportFacts,input:ReportQuery):DashboardReportResponse {
 const query=ReportQuerySchema.parse(input),today=businessDateAt(facts.asOf),day=query.date;
 const basis=day>today?'PLANNED':day===today?'ACTUAL_NOW':'ACTUAL_DAY_END';
 const at=day===today?Date.parse(facts.asOf):Date.parse(`${day}T23:59:59.999+08:00`);
 const rooms=facts.rooms.filter(room=>!room.archived&&room.kind==='GUEST'&&(!query.buildingId||room.buildingId===query.buildingId));
 const roomIds=new Set(rooms.map(room=>room.id));
 const eligible=units(facts).filter(unit=>roomIds.has(unit.stay.roomId));
 const selected=eligible.filter(unit=>basis==='PLANNED'?unit.active&&contains(unit.during,day):atInstant(unit,at));
 const details=new Map<string,ReportDetail>();
 for(const room of rooms){
  const actual=selected.filter(unit=>unit.stay.roomId===room.id);
  const unknown=actual.some(unit=>unit.personId===null);
  const actualHeld=actual.some(unit=>unit.stay.exclusive)?room.bedCount:new Set(actual.flatMap(unit=>unit.occupant?[unit.occupant.bedId]:[])).size;
  const roomFacts:RoomStateFacts={...room.facts,occupancies:actual.length?[{from:day,to:null,people:unknown?null:new Set(actual.map(unit=>unit.personId)).size,occupiedBeds:unknown?null:new Set(actual.flatMap(unit=>unit.occupant?[unit.occupant.bedId]:[])).size,heldBeds:actualHeld,unknownReason:unknown?UNKNOWN:null}]:[]};
  if(basis==='PLANNED'){
   const roomUnits=eligible.filter(unit=>unit.stay.roomId===room.id&&unit.active);
   // Derive the same room-state priority using finite plan projections, never an open actual end.
   roomFacts.occupancies=[day,dayAfter(day)].flatMap(date=>{
    const projected=roomUnits.filter(unit=>unit.start!==null&&Date.parse(unit.start)<=Date.parse(facts.asOf)&&contains(unit.during,date));
    if(!projected.length)return [];
    const unknown=projected.some(unit=>unit.personId===null),beds=new Set(projected.flatMap(unit=>unit.occupant?[unit.occupant.bedId]:[])).size;
    return [{from:date,to:dayAfter(date),people:unknown?null:new Set(projected.map(unit=>unit.personId)).size,occupiedBeds:unknown?null:beds,heldBeds:projected.some(unit=>unit.stay.exclusive)?room.bedCount:beds,unknownReason:unknown?UNKNOWN:null}];
   });
   const pending=roomUnits.filter(unit=>unit.start===null);
   const exclusivePlans=new Map(pending.filter(unit=>unit.stay.exclusive).map(unit=>[unit.stay.stayId,{...unit.stay.during,active:true,heldBeds:room.bedCount}]));
   for(const stay of facts.stays.filter(stay=>stay.roomId===room.id&&stay.active&&stay.capacityRetained))exclusivePlans.set(stay.stayId,{...stay.during,active:true,heldBeds:room.bedCount});
   roomFacts.reservations=[...exclusivePlans.values(),...pending.filter(unit=>!unit.stay.exclusive).map(unit=>({...unit.during,active:true,heldBeds:1}))];
  }
  const state=deriveRoomState(roomFacts,day,{asOf:facts.asOf});
  add(details,roomDetail(room,'ROOMS_TOTAL',day,1));add(details,roomDetail(room,'BEDS_TOTAL',day,room.bedCount));
  const stateMetric={CLOSED:'ROOMS_CLOSED',IN_HOUSE:'ROOMS_IN_HOUSE',NEEDS_CLEANING:'ROOMS_NEEDS_CLEANING',HELD:'ROOMS_HELD',AVAILABLE:'ROOMS_AVAILABLE',NON_GUEST:'ROOMS_TOTAL'} as const;
  add(details,roomDetail(room,stateMetric[state.baseState],day,1));
  const plannedMaintenance=(room.maintenanceClosures??[]).some(item=>item.active&&contains(item,day));
  const actualMaintenance=basis!=='PLANNED'&&(room.facts.maintenance??[]).some(item=>Date.parse(item.from)<=at&&(item.releasedAt===null||at<Date.parse(item.releasedAt)));
  if(plannedMaintenance||actualMaintenance)add(details,roomDetail(room,'ROOMS_MAINTENANCE',day,1));
  if(state.needsVerification)add(details,roomDetail(room,'ROOMS_NEEDS_VERIFICATION',day,1));
  if(state.baseState!=='CLOSED'&&state.baseState!=='NEEDS_CLEANING')add(details,roomDetail(room,'BEDS_AVAILABLE',day,Math.max(0,room.bedCount-state.heldBeds)));
 }
 function headcount(unit:Unit,metric:ReportMetric,date:string,keySuffix=''){
  const key=unit.personId??`unknown:${unit.stay.roomId}`;
  add(details,row(unit,metric,`${key}${keySuffix}`,date));
 }
 for(const unit of selected){
  headcount(unit,'PEOPLE_CURRENT',day);
  add(details,row(unit,'BEDS_OCCUPIED',unit.occupant?.bedId??`unknown:${unit.stay.roomId}`,day));
  if(basis!=='PLANNED'&&day>unit.during.to)headcount(unit,'PEOPLE_OVERDUE',day);
 }
 for(const unit of eligible){
  const actualStart=unit.start!==null&&Date.parse(unit.start)<=Math.min(at,Date.parse(facts.asOf));
  const actualEnd=unit.end!==null&&Date.parse(unit.end)<=Math.min(at,Date.parse(facts.asOf));
  if(!unit.previous&&(basis==='PLANNED'?unit.active&&unit.during.from===day:actualStart&&businessDateAt(unit.start!)===day))headcount(unit,'PEOPLE_ARRIVING',day);
  if(!unit.moved&&(basis==='PLANNED'?unit.active&&unit.during.to===day:actualEnd&&businessDateAt(unit.end!)===day))headcount(unit,'PEOPLE_DEPARTING',day);
  // Today's uncompleted work is distinct from actual arrival/departure events. Historical
  // queries must not reconstruct a past pending queue from today's current active flags.
  if(basis==='ACTUAL_NOW'&&unit.active){
   if(!unit.previous&&unit.during.from===day&&unit.start===null)headcount(unit,'PEOPLE_PENDING_ARRIVAL',day);
   if(!unit.moved&&unit.during.to===day&&actualStart&&unit.end===null)headcount(unit,'PEOPLE_PENDING_DEPARTURE',day);
  }
  if(unit.active&&contains(unit.during,day))headcount(unit,'PEOPLE_TONIGHT',day);
 }
 const unallocated=new Map<string,ReportDetail>();
 if(basis==='ACTUAL_NOW')for(const item of facts.unallocatedArrivals??[]){
  if(item.during.from!==day)continue;
  const key=item.personId??`unallocated:${item.reservationId}`;
  const detail:ReportDetail={key:`PEOPLE_PENDING_ARRIVAL:${key}`,metric:'PEOPLE_PENDING_ARRIVAL',amount:item.personId===null?null:1,unknownReason:item.personId===null?UNKNOWN:null,businessDate:day,personId:item.personId,reservationId:item.reservationId,reservationReference:item.reservationReference,reservationLinks:[{id:item.reservationId,reference:item.reservationReference}],roomId:null,roomNumber:'待分房',stayIds:[],occupantIds:[],source:item.source,teamCategoryId:item.teamCategoryId,teamCategoryNameSnapshot:item.teamCategoryNameSnapshot};
  if(!item.assignedElsewhere)add(unallocated,structuredClone(detail));
  if(!query.buildingId)add(details,detail);
 }
 const unallocatedPendingArrivals=total([...unallocated.values()]);
 const future=Array.from({length:7},(_,index)=>{
  const date=dayAfter(day,index+1),rows=new Map<string,ReportDetail>();
  for(const unit of eligible.filter(unit=>unit.active&&contains(unit.during,date))){
   add(rows,row(unit,'PEOPLE_FUTURE',unit.personId??`unknown:${unit.stay.roomId}`,date));
   headcount(unit,'PEOPLE_FUTURE',date);
  }
  return {date,people:total([...rows.values()]),details:[...rows.values()]};
 });
 const rows=[...details.values()];
 const occupiedRooms=new Set(selected.map(unit=>unit.stay.roomId)).size;
 const roomOccupancy={occupiedRooms,totalRooms:rooms.length,ratio:rooms.length===0?null:occupiedRooms/rooms.length,detailKeys:rows.filter(item=>item.metric==='PEOPLE_CURRENT').map(item=>item.key)};
 return {query,generatedAt:facts.asOf,temporalBasis:basis,unallocatedPendingArrivals,metrics:metrics(REPORT_DASHBOARD_METRICS,rows),roomOccupancy,future,details:rows};
}
const REPORT_SOURCE_LABELS:Record<ReportStayFact['source'],string>={DINGTALK:'钉钉审批',FRONT_DESK:'前台预约',WALK_IN:'现场入住',TEAM:'团队'};
/** Completed Beijing nights only; no extrapolation of actual unreturned stays into future days. */
export function buildUsageReport(facts:ReportFacts,input:ReportRangeQuery):UsageReportResponse {
 const query=ReportRangeQuerySchema.parse(input),today=businessDateAt(facts.asOf),at=Date.parse(facts.asOf);
 const roomIds=new Set(facts.rooms.filter(room=>!query.buildingId||room.buildingId===query.buildingId).map(room=>room.id));
 const startAt=Date.parse(`${query.from}T00:00:00+08:00`),endAt=Date.parse(`${query.to}T00:00:00+08:00`);
 const details=new Map<string,ReportDetail>();
 const mixedCategoryKeys=new Set<string>();
 // Deduplicate globally before grouping. Conflicting source/category provenance gets a
 // MIXED bucket; never choose a source from the first/random UUID or count the unit twice.
 function addUsage(detail:ReportDetail){const previous=details.get(detail.key);if(previous&&(previous.teamCategoryId!==detail.teamCategoryId||previous.teamCategoryNameSnapshot!==detail.teamCategoryNameSnapshot))mixedCategoryKeys.add(detail.key);add(details,detail);}
 for(const unit of units(facts)){
  const s=unit.stay;
  if(query.buildingId&&!roomIds.has(s.roomId)||query.source&&s.source!==query.source||query.teamCategoryId&&s.teamCategoryId!==query.teamCategoryId)continue;
  if(unit.start===null||Date.parse(unit.start)>at)continue;
  const actualStart=Date.parse(unit.start),actualEnd=unit.end===null?at:Math.min(Date.parse(unit.end),at);
  if(actualEnd<startAt||actualStart>=endAt||actualStart!==actualEnd&&actualEnd===startAt)continue;
  addUsage(row(unit,'PERSON_VISITS',unit.personId===null?`unknown:${s.reservationId}`:`${unit.personId}:${s.reservationId}`,businessDateAt(unit.start)));
  const from=[businessDateAt(unit.start),query.from].sort().at(-1)!;
  const to=[unit.end===null?today:businessDateAt(unit.end),today,query.to].sort()[0]!;
  for(let day=from;day<to;day=dayAfter(day)){
   addUsage(row(unit,'PERSON_NIGHTS',`${unit.personId??`unknown:${s.roomId}`}:${day}`,day));
   addUsage(row(unit,'ROOM_NIGHTS',`${s.roomId}:${day}`,day,1));
  }
 }
 const rows=[...details.values()],groupRows=new Map<string,{label:string;rows:ReportDetail[]}>();
 for(const detail of rows){
  const mixed=mixedCategoryKeys.has(detail.key);
  const key=query.groupBy==='NONE'?'ALL':query.groupBy==='SOURCE'?detail.source??'MIXED':detail.teamCategoryId===null?(mixed?'MIXED':'UNCATEGORIZED'):`${detail.teamCategoryId}:${detail.teamCategoryNameSnapshot??''}`;
  const label=query.groupBy==='NONE'?'全部':query.groupBy==='SOURCE'?(detail.source===null?'多来源共用':REPORT_SOURCE_LABELS[detail.source]):detail.teamCategoryNameSnapshot??(mixed?'多类别共用':'未分类');
  const group=groupRows.get(key)??{label,rows:[]};group.rows.push(detail);groupRows.set(key,group);
 }
 return {query,generatedAt:facts.asOf,actualThrough:today,metrics:metrics(REPORT_USAGE_METRICS,rows),groups:[...groupRows].map(([key,group])=>({key,label:group.label,metrics:metrics(REPORT_USAGE_METRICS,group.rows),detailKeys:group.rows.map(detail=>detail.key)})),details:rows};
}
export const buildRangeReport=buildUsageReport;
