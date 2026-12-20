import { logout } from './helpers/session.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { PersonWriteResponseSchema, auditPageSchema, BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, DraftResponseSchema, ReservationResponseSchema } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports.js';

async function expandAudit(page: Page, row: Locator) {
 const button = row.getByRole('button', { name: '展开', exact: true });
 const id = await button.getAttribute('aria-controls'); expect(id).toBeTruthy();
 await button.click(); const detail = page.locator(`[id="${id}"]`); await expect(detail).toBeVisible(); return detail;
}
test('OPS-01 管理员按客档读取分页历史，手机查询完整且隐藏私密正文', async ({ page }) => {
 await reportLogin(page);
 const person = PersonWriteResponseSchema.parse(await reportWrite(page, '/people', { name: '合成审计访客', gender: 'FEMALE', phone: null, document: null, preferences: [], remarks: '' }));
 await page.setViewportSize({width:360,height:800}); await page.goto('/people/'+person.personId);
 await expect(page.getByRole('link',{name:'查看客档操作记录',exact:true})).toBeVisible();
 for (let i=0;i<102;i++) expect((await page.request.get('/api/people/'+person.personId)).ok()).toBe(true);
 const first = auditPageSchema.parse(await (await page.request.get('/api/audit/person/'+person.personId)).json());
 expect(first.events).toHaveLength(100); expect(first.nextCursor).not.toBeNull();
 const second = auditPageSchema.parse(await (await page.request.get('/api/audit/person/'+person.personId+'?after='+first.nextCursor)).json());
 await page.getByRole('link',{name:'查看客档操作记录',exact:true}).click();
 await expect(page.getByRole('heading',{name:'操作审计',exact:true})).toBeVisible();
 await expect(page.getByTestId('audit-event')).toHaveCount(100);
 await page.getByRole('button',{name:'加载较新的记录',exact:true}).click();
 await expect(page.getByTestId('audit-event')).toHaveCount(100+second.events.length);
 await expect(page.getByTestId('audit-event').first()).toContainText('合成管理员');
 await expect(page.getByTestId('audit-event').first()).toContainText('建立客档');
 const detail = await expandAudit(page, page.getByTestId('audit-event').first());
 await expect(detail).toContainText('操作时间'); await expect(detail).toContainText('入库时间');
 await expect(detail.locator('.audit-facts')).toContainText('版本：1');
 await expect(detail).not.toContainText('合成审计访客');
 const ids = await page.getByTestId('audit-event').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-event-id')));
 expect(new Set(ids).size).toBe(ids.length);
 expect(ids).toEqual([...first.events, ...second.events].map(event => event.id));
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await expect(page.locator('main')).not.toContainText('合成审计访客');
});
test('OPS-01 OPS-02 运维页面显示缺少备份与恢复演练，前台不能读取审计', async ({ page }) => {
 await reportLogin(page); await page.goto('/operations');
 await expect(page.getByRole('heading',{name:'运行与恢复',exact:true})).toBeVisible();
 await expect(page.locator('main')).toContainText('尚无成功备份记录');
 await expect(page.locator('main')).toContainText('尚无成功恢复演练');
 await expect(page.locator('main')).toContainText('自动清理保持关闭');
 await page.getByRole('button',{name:'刷新运行状态',exact:true}).click();
 await expect(page.getByTestId('operations-result')).toBeVisible();
 await logout(page);
 await reportLogin(page,'合成前台');
 await expect(page.getByRole('link',{name:'操作审计',exact:true})).toHaveCount(0);
 await page.goto('/operations'); await expect(page).toHaveURL(/\/forbidden$/u);
 expect((await page.request.get('/api/operations/health')).status()).toBe(403);
});

test('OPS-01 IDC-04 房间、订单与客档入口在360px显示同一实际分房记录及历史边界',async({page},testInfo)=>{
 await reportLogin(page);await page.setViewportSize({width:360,height:780});const suffix=crypto.randomUUID().slice(0,8);
 const building=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:'合成审计关联楼'+suffix,keyMode:'NONE'})).building;
 const floor=FloorResponseSchema.parse(await reportWrite(page,'/floors',{buildingId:building.id,name:'合成审计关联层',sortOrder:1})).floor;
 const type=RoomTypeResponseSchema.parse(await reportWrite(page,'/room-types',{name:'合成审计关联型'+suffix,defaultBedCount:1,genderPolicy:'ANY',referencePriceCents:null})).roomType;
 const room=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:type.id,kind:'GUEST',number:'审计关联'+suffix,bedCount:1,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room;
 const date=(offset:number)=>new Date(Date.now()+offset*86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),during={from:date(1),to:date(3)},draftId=crypto.randomUUID(),memberId=crypto.randomUUID();
 const draft=DraftResponseSchema.parse(await reportWrite(page,'/reservation-drafts/'+draftId,{expectedVersion:0,payload:{source:'FRONT_DESK',mode:'PERSON',during,contact:null,referrer:null,remarks:'合成审计私密备注',members:[{id:memberId,personId:null,name:'合成关联来客',gender:'FEMALE',phone:null,document:{action:'CLEAR'}}]}},'PUT')).draft;
 let reservation=ReservationResponseSchema.parse(await reportWrite(page,'/reservations',{draftId,draftVersion:draft.version})).reservation;
 reservation=ReservationResponseSchema.parse(await reportWrite(page,`/reservations/${reservation.id}/allocation/commit`,{expectedVersion:reservation.version,placements:[{clientId:crypto.randomUUID(),roomId:room.id,roomVersion:room.version,during,allocationMode:'SHARED',mode:'PERSON',memberIds:[memberId]}]})).reservation;
 const response=await page.request.get('/api/audit/room/'+room.id);expect(response.ok()).toBe(true);const allocation=auditPageSchema.parse(await response.json()).events.find(event=>event.action==='reservation.allocated');expect(allocation).toBeDefined();
 async function check(expected:ReturnType<typeof auditPageSchema.parse>){
  await expect(page.getByRole('heading',{name:'操作审计',exact:true})).toBeVisible();await expect(page.locator(`[data-event-id="${allocation!.id}"]`)).toContainText('安排房间');
  const detail = await expandAudit(page, page.locator(`[data-event-id="${allocation!.id}"]`));
  await expect(detail).toContainText('操作时间'); await expect(detail).toContainText('入库时间');
  await expect(detail).not.toContainText('合成审计私密备注'); await expect(detail).not.toContainText('合成关联来客');
  await expect(page.locator('main')).toContainText('关联历史依据已记录的对象关系；更早订单操作请查看订单记录。');
  await expect(page.locator('main')).not.toContainText('合成审计私密备注');await expect(page.locator('main')).not.toContainText('合成关联来客');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const entries=page.getByTestId('audit-event');await expect(entries).toHaveCount(expected.events.length);
  const positions=await entries.evaluateAll(nodes=>nodes.map(node=>({id:node.getAttribute('data-event-id'),top:node.getBoundingClientRect().top})));
  expect(positions.map(entry=>entry.id)).toEqual(expected.events.map(event=>event.id));
  for(let index=1;index<positions.length;index++)expect(positions[index]!.top,'审计视觉位置必须遵守服务端记录顺序').toBeGreaterThan(positions[index-1]!.top);
 }
 async function openAudit(link:Locator,path:string){
  const responsePromise=page.waitForResponse(value=>new URL(value.url()).pathname===path&&value.request().method()==='GET');
  await link.click();const response=await responsePromise;expect(response.ok()).toBe(true);await check(auditPageSchema.parse(await response.json()));
 }
 await page.goto('/rooms');await page.getByLabel('楼栋',{exact:true}).selectOption(building.id);await page.getByLabel('楼层',{exact:true}).selectOption(floor.id);await page.getByRole('button',{name:new RegExp(room.number)}).click();await openAudit(page.getByRole('dialog',{name:'房间 '+room.number,exact:true}).getByRole('link',{name:'查看房间操作记录',exact:true}),'/api/audit/room/'+room.id);
 await page.goto('/reservations/'+reservation.id);await openAudit(page.getByRole('link',{name:'查看订单操作记录',exact:true}),'/api/audit/reservation/'+reservation.id);
 await page.goto('/people/'+reservation.members[0]!.personId);await openAudit(page.getByRole('link',{name:'查看客档操作记录',exact:true}),'/api/audit/person/'+reservation.members[0]!.personId);
 if(testInfo.project.name==='chromium'){
  await page.screenshot({path:testInfo.outputPath('audit-relations-360.png'),fullPage:true});
 }
});
