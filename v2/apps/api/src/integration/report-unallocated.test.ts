import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { DashboardReportResponseSchema, ReservationResponseSchema, ReportExportResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { teamFixture } from './team-test-fixtures.js';
import { reportDateOffset } from '../report-query.js';
import { runStayRules } from '../stay-rules.js';
let f:Awaited<ReturnType<typeof teamFixture>>;
beforeAll(async()=>{f=await teamFixture();});afterAll(async()=>{await f?.app.close();});
const today=()=>businessDateAt(new Date());
async function order(count=1,mode:'PERSON'|'ROOM_BLOCK'='PERSON',source:'FRONT_DESK'|'TEAM'='FRONT_DESK',from:string=today(),personId:string|null=null){return f.create({source,mode,during:{from,to:reportDateOffset(from,2)},contact:source==='TEAM'?{name:'合成班主任',phone:null}:null,referrer:null,remarks:'',members:Array.from({length:count},()=>({id:randomUUID(),personId,name:'合成待分房客',gender:'MALE',phone:null,document:{action:'CLEAR'}}))});}
async function room(){const db=f.app.runtime.db,building=randomUUID(),floor=randomUUID(),type=randomUUID(),id=randomUUID();await db.transaction().execute(async tx=>{await tx.insertInto('building').values({id:building,name:syntheticLabel(building),key_mode:'NONE'}).execute();await tx.insertInto('floor').values({id:floor,building_id:building,name:'合成待分房层'}).execute();await tx.insertInto('room_type').values({id:type,name:syntheticLabel(type),default_bed_count:3,gender_policy:'MALE'}).execute();await tx.insertInto('room').values({id,building_id:building,floor_id:floor,room_type_id:type,number:'合成待分房101',kind:'GUEST'}).execute();await tx.insertInto('bed').values([1,2,3].map(n=>({id:randomUUID(),room_id:id,label:`床${n}`}))).execute();});return{id,building};}
async function report(buildingId?:string){const reply=await f.read(`/reports/dashboard${buildingId?`?buildingId=${buildingId}`:''}`);expect(reply.statusCode,reply.body).toBe(200);return DashboardReportResponseSchema.parse(reply.json());}
async function assign(r:Awaited<ReturnType<typeof order>>,target:Awaited<ReturnType<typeof room>>,memberIds=r.members.map(m=>m.id)){const reply=await f.write(`/reservations/${r.id}/allocation/commit`,{expectedVersion:r.version,placements:[{clientId:randomUUID(),mode:r.mode,roomId:target.id,roomVersion:1,during:r.during,allocationMode:'EXCLUSIVE',...(r.mode==='PERSON'?{memberIds}:{gender:'MALE'})}]});expect(reply.statusCode,reply.body).toBe(200);return ReservationResponseSchema.parse(reply.json()).reservation;}
it('RPT-01 RPT-02 RPT-03 partial allocation and cross-order same person preserve all links and do not inflate building omissions or XLSX',async()=>{
 const target=await room(),base=await order(3),r=await assign(base,target,base.members.slice(0,2).map(m=>m.id)),duplicate=await order(1,'PERSON','FRONT_DESK',today(),r.members[0]!.personId);
 const team=await order(1,'PERSON','TEAM');
 const all=await report(),building=await report(target.building);
 const row=all.details.find(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.personId===r.members[0]!.personId);
 expect.soft(row).toMatchObject({roomId:null,roomNumber:'待分房',reservationLinks:expect.arrayContaining([{id:r.id,reference:r.reference},{id:duplicate.id,reference:duplicate.reference}])});
 expect(all.details.filter(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.personId===r.members[0]!.personId)).toHaveLength(1);
 expect(building.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(2);
 expect(building.details.some(x=>x.personId===team.members[0]!.personId)).toBe(false);
 const assigned=new Set(all.details.filter(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.stayIds.length).map(x=>x.personId));
 const onlyPending=all.details.filter(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.roomId===null&&x.personId!==null&&!assigned.has(x.personId));
 expect.soft(building.unallocatedPendingArrivals).toMatchObject({knownValue:onlyPending.length});
 const created=await f.write('/reports/exports',{kind:'DASHBOARD',query:{date:today()}});expect(created.statusCode,created.body).toBe(201);
 const receipt=ReportExportResponseSchema.parse(created.json()),file=await f.read(receipt.downloadUrl.replace('/api',''));expect(file.statusCode).toBe(200);
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(file.rawPayload as unknown as ExcelJS.Buffer);
 const serialized=JSON.stringify(workbook.model);expect(serialized.includes('待分房')).toBe(true);expect(serialized.includes(r.reference)).toBe(true);expect(serialized.includes(duplicate.reference)).toBe(true);expect(serialized.includes('合成待分房客')).toBe(false);
 const stay=r.stays[0]!,occupant=stay.occupants!.find(x=>x.personId===r.members[0]!.personId)!;
 const arrived=await f.write(`/reservations/${r.id}/stays/check-in`,{expectedVersion:r.version,selections:[{scope:'PEOPLE',stayId:stay.id,expectedStayVersion:stay.version,occupantIds:[occupant.id]}],occurrence:{kind:'NOW'}});expect(arrived.statusCode,arrived.body).toBe(200);
 const after=await report();expect(after.details.some(x=>x.metric==='PEOPLE_ARRIVING'&&x.personId===occupant.personId)).toBe(true);
 expect(after.details.find(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.personId===occupant.personId)?.reservationLinks).toContainEqual({id:duplicate.id,reference:duplicate.reference});

});
it('RPT-01 RPT-02 unallocated TEAM ROOM_BLOCK stays unknown regardless of roster size, and earlier plans/cancellations are excluded',async()=>{
 const pending=await order(24,'ROOM_BLOCK','TEAM'),previous=await order(1,'PERSON','TEAM',reportDateOffset(today(),-1)),cancelled=await order();
 const reply=await f.write(`/reservations/${cancelled.id}/cancel`,{expectedVersion:cancelled.version,reason:'合成取消待分房'});expect(reply.statusCode,reply.body).toBe(200);
 const all=await report();expect.soft(all.details.find(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.reservationId===pending.id)).toMatchObject({amount:null,personId:null,roomId:null,roomNumber:'待分房',unknownReason:expect.stringContaining('未登记')});
 expect(all.details.some(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&[previous.id,cancelled.id].includes(x.reservationId??''))).toBe(false);
 const emptyBuilding=randomUUID();await f.app.runtime.db.insertInto('building').values({id:emptyBuilding,name:syntheticLabel(emptyBuilding),key_mode:'NONE'}).execute();
 const empty=await report(emptyBuilding);expect(empty.metrics.ROOMS_TOTAL.value).toBe(0);expect(empty.metrics.PEOPLE_PENDING_ARRIVAL.value).toBe(0);
 expect(empty.unallocatedPendingArrivals).toEqual(all.unallocatedPendingArrivals);expect(empty.unallocatedPendingArrivals?.unknownCount).toBeGreaterThan(0);

 const future=await f.read(`/reports/dashboard?date=${reportDateOffset(today(),1)}`);expect(DashboardReportResponseSchema.parse(future.json()).details.some(x=>x.metric==='PEOPLE_PENDING_ARRIVAL')).toBe(false);
});
it('RPT-01 STAY-07 actual 21:59/22:00 rule transition removes marked NO_SHOW, while untouched unallocated and before-mark pending remain',async()=>{
 const target=await room(),reserved=await assign(await order(),target),untouched=await order(),unused=await assign(await order(),await room());
 const original=await f.app.runtime.db.selectFrom('stay_settings').selectAll().where('singleton','=',true).executeTakeFirstOrThrow();
 try{
  await f.app.runtime.db.updateTable('stay_settings').set({no_show_enabled:true,no_show_local_time:'22:00',overdue_auto_checkout_enabled:false}).where('singleton','=',true).execute();
  const mark=await f.write(`/reservations/${unused.id}/stays/${unused.stays[0]!.id}/unused`,{expectedVersion:unused.version,expectedStayVersion:unused.stays[0]!.version,reason:'合成纠正未使用',occurrence:{kind:'NOW'}});expect(mark.statusCode,mark.body).toBe(200);
  const before=await runStayRules(f.app.runtime,new Date(`${today()}T21:59:59+08:00`),[reserved.id,untouched.id]);expect(before.failed).toBe(0);
  const beforeReport=await report();expect(beforeReport.details.some(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.reservationId===reserved.id)).toBe(true);
  const after=await runStayRules(f.app.runtime,new Date(`${today()}T22:00:00+08:00`),[reserved.id,untouched.id]);expect(after.failed).toBe(0);
  const afterReport=await report();expect(afterReport.details.some(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&[reserved.id,unused.id].includes(x.reservationId??''))).toBe(false);
  expect.soft(afterReport.details.some(x=>x.metric==='PEOPLE_PENDING_ARRIVAL'&&x.reservationId===untouched.id)).toBe(true);
  expect((await f.app.runtime.db.selectFrom('room_stay_occupant').select('release_kind').where('reservation_id','=',reserved.id).execute()).map(x=>x.release_kind)).toEqual(['NO_SHOW']);
 }finally{await f.app.runtime.db.updateTable('stay_settings').set({no_show_enabled:original.no_show_enabled,no_show_local_time:original.no_show_local_time,overdue_auto_checkout_enabled:original.overdue_auto_checkout_enabled}).where('singleton','=',true).execute();}
});
