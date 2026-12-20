import { logout } from './helpers/session.js';
import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, DraftResponseSchema, ReservationResponseSchema, DashboardReportResponseSchema } from '@hms/contracts';
import { reportLogin, reportWrite, dashboard, dashboardMetric, openReportHelp, closeReportHelp } from './helpers/reports';
const excel=createRequire(new URL('../../api/package.json',import.meta.url))('exceljs') as {Workbook:new()=>{xlsx:{load(bytes:Uint8Array):Promise<unknown>};model:unknown;getWorksheet(name:string):{getSheetValues():unknown[]}}};
test('RPT-01 RPT-02 RPT-03：全院待分房与楼栋按客档去重，团队未知及多订单安全Excel可以核对',async({page},info)=>{
 await page.setViewportSize({width:360,height:780});await reportLogin(page);
 const initial=DashboardReportResponseSchema.parse(await(await page.request.get('/api/reports/dashboard')).json()),today=initial.query.date,during={from:today,to:new Date(Date.parse(`${today}T00:00:00Z`)+2*86400000).toISOString().slice(0,10)},suffix=crypto.randomUUID().slice(0,8);
 const building=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:`合成待分房${suffix}`,keyMode:'NONE'})).building;
 const empty=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:`合成空楼${suffix}`,keyMode:'NONE'})).building;
 const floor=FloorResponseSchema.parse(await reportWrite(page,'/floors',{buildingId:building.id,name:'合成层',sortOrder:1})).floor;
 const type=RoomTypeResponseSchema.parse(await reportWrite(page,'/room-types',{name:`合成待分房型${suffix}`,defaultBedCount:3,genderPolicy:'MALE',referencePriceCents:null})).roomType;
 const room=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:type.id,kind:'GUEST',number:'合成待分房101',bedCount:3,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room;
 async function order(count:number,mode:'PERSON'|'ROOM_BLOCK'='PERSON',personId:string|null=null){const id=crypto.randomUUID(),draft=DraftResponseSchema.parse(await reportWrite(page,`/reservation-drafts/${id}`,{expectedVersion:0,payload:{source:'TEAM',mode,during,contact:{name:'合成班主任',phone:null},referrer:null,remarks:'',members:Array.from({length:count},()=>({id:crypto.randomUUID(),personId,name:'合成待分房隐私名称',gender:'MALE',phone:null,document:{action:'CLEAR'}}))}},'PUT')).draft;return ReservationResponseSchema.parse(await reportWrite(page,'/reservations',{draftId:id,draftVersion:draft.version})).reservation;}
 const base=await order(3),assigned=ReservationResponseSchema.parse(await reportWrite(page,`/reservations/${base.id}/allocation/commit`,{expectedVersion:base.version,placements:[{clientId:crypto.randomUUID(),mode:'PERSON',roomId:room.id,roomVersion:room.version,during,allocationMode:'EXCLUSIVE',memberIds:base.members.slice(0,2).map(m=>m.id)}]})).reservation;
 const duplicate=await order(1,'PERSON',assigned.members[0]!.personId),unknown=await order(24,'ROOM_BLOCK');
 await logout(page);await reportLogin(page,'合成前台');
 await page.goto('/reports');await page.getByLabel('统计日期',{exact:true}).fill(today);await page.getByLabel('统计楼栋',{exact:true}).selectOption('');await page.getByRole('button',{name:'查询工作台统计',exact:true}).click();await expect(page.getByTestId('report-basis')).toContainText('全部楼栋');
 await page.getByTestId('metric-PEOPLE_PENDING_ARRIVAL').click();
 const key=`PEOPLE_PENDING_ARRIVAL:${assigned.members[0]!.personId}`,details=page.getByTestId('report-details'),row=details.locator(`[data-report-key="${key}"]`);
 for(let n=0;await row.count()===0&&n<100;n++){const next=details.getByRole('button',{name:'下一页统计明细',exact:true});if(!await next.isVisible()||!await next.isEnabled())break;await next.click();}
 await expect(row).toContainText('待分房');await expect(row.getByRole('link',{name:`核对订单 ${assigned.reference}`,exact:true})).toBeVisible();await expect(row.getByRole('link',{name:`核对订单 ${duplicate.reference}`,exact:true})).toBeVisible();
 const report=DashboardReportResponseSchema.parse(await(await page.request.get('/api/reports/dashboard')).json());
 expect(report.details.filter(d=>d.metric==='PEOPLE_PENDING_ARRIVAL'&&d.personId===assigned.members[0]!.personId)).toHaveLength(1);
 expect(report.details.find(d=>d.metric==='PEOPLE_PENDING_ARRIVAL'&&d.reservationId===unknown.id)).toMatchObject({amount:null,personId:null,roomId:null});
 await page.getByRole('button',{name:'生成 Excel 快照',exact:true}).click();await expect(page.getByTestId('report-export-ready')).toBeVisible();const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'下载已生成的 Excel',exact:true}).click();const download=await downloading,workbook=new excel.Workbook();await workbook.xlsx.load(await readFile((await download.path())!));
 const text=JSON.stringify(workbook.model);for(const value of ['待分房',assigned.reference,duplicate.reference,unknown.reference])expect(text.includes(value)).toBe(true);expect(text.includes('合成待分房隐私名称')).toBe(false);
 await dashboard(page,building.id,today);await expect(dashboardMetric(page,'PEOPLE_PENDING_ARRIVAL').locator('.report-number')).toHaveText('2');await expect(page.getByTestId('unallocated-pending-note')).toContainText('未计入本楼');await expect(page.getByTestId('unallocated-pending-note')).toContainText('未登记');
 await openReportHelp(page,'人数统计口径');await expect(page.getByTestId('arrival-departure-basis')).toContainText('已经实际入住');await closeReportHelp(page,'人数统计口径');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath('unallocated-report-360.png'),fullPage:true});
 await dashboard(page,empty.id,today);await expect(dashboardMetric(page,'ROOMS_TOTAL').locator('.report-number')).toHaveText('0');await expect(dashboardMetric(page,'PEOPLE_PENDING_ARRIVAL').locator('.report-number')).toHaveText('0');await expect(page.getByTestId('unallocated-pending-note')).toContainText('未登记');
 await expect(dashboardMetric(page,'ROOMS_TOTAL')).toHaveClass(/report-zero-row/);
});
