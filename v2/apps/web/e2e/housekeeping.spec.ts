import { expectSignedIn, logout } from './helpers/session.js';
import {WechatInvitationResponseSchema} from '@hms/contracts';
import { expect, test, type Page } from '@playwright/test';
async function login(page:Page,name='合成管理员'){await page.goto('/login');await page.getByLabel('合成身份').selectOption({label:name});await page.getByRole('button',{name:'使用合成身份进入'}).click();await expectSignedIn(page);}

test('HK-02 IAM-03：管理员发一次邀请码，刷新不显示旧码，撤销后可重新发出',async({page})=>{
  await page.setViewportSize({width:360,height:780});await login(page);await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('navigation',{name:'更多导航',exact:true}).getByRole('link',{name:'微信绑定',exact:true}).click();await page.getByLabel('邀请员工',{exact:true}).selectOption({label:'合成待授权'});await page.getByRole('button',{name:'生成一次邀请码',exact:true}).click();await expect(page.getByTestId('wechat-invitation-code')).toBeVisible();const code=await page.getByTestId('wechat-invitation-code').innerText();expect(code.length).toBeGreaterThan(30);expect(await page.evaluate(()=>JSON.stringify({...sessionStorage,...localStorage}))).not.toContain(code);await page.reload();await expect(page.getByTestId('wechat-invitation-code')).toHaveCount(0);await expect(page.getByText('邀请码只在发出时显示一次')).toBeVisible();const row=page.getByTestId('invitation-list').locator('article').filter({hasText:'合成待授权'}).first();await row.getByRole('button',{name:'撤销邀请码',exact:true}).click();await page.getByLabel('确认撤销此邀请码').check();await page.getByRole('button',{name:'确认撤销邀请码',exact:true}).click();await expect(row).toContainText('已撤销');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('HK-02 IAM-02：邀请码已生成但响应丢失，回执不重放秘密，前台无管理权限',async({page})=>{
  await login(page);await page.goto('/wechat-bindings');await page.getByLabel('邀请员工',{exact:true}).selectOption({label:'合成管理员'});await page.route('**/api/wechat/invitations',async route=>{if(route.request().method()!=='POST'){await route.continue();return;}await route.fetch();await route.abort('connectionfailed');},{times:1});await page.getByRole('button',{name:'生成一次邀请码',exact:true}).click();await expect(page.getByRole('alert')).toContainText('结果待核对');await page.reload();await page.getByRole('button',{name:'用原请求核对',exact:true}).click();await expect(page.getByTestId('invitation-reissue-help')).toBeVisible();await expect(page.getByTestId('wechat-invitation-code')).toHaveCount(0);await logout(page);await login(page,'合成前台');await page.goto('/wechat-bindings');await expect(page.getByRole('heading',{name:'当前岗位无权查看此页面'})).toBeVisible();
});

test('HK-05 HK-07：前台任务入口与保洁维修完成权限分开',async({page})=>{
  await login(page,'合成保洁');await page.goto('/tasks');await expect(page.getByRole('heading',{name:'清扫与维修任务',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'新建维修或巡房',exact:true})).toHaveCount(0);await expect(page.getByRole('link',{name:'微信绑定',exact:true})).toHaveCount(0);
});

import { BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, SessionResponseSchema, DraftResponseSchema, ReservationResponseSchema, StayOperationResponseSchema, TaskResponseSchema, TaskPageSchema } from '@hms/contracts';
function day(offset=0){return new Date(Date.now()+8*3600000+offset*86400000).toISOString().slice(0,10);}
async function write(page:Page,path:string,data:object,method:'POST'|'PUT'='POST'){
  const session=SessionResponseSchema.parse(await(await page.request.get('/api/session')).json());
  const response=await page.request.fetch('/api'+path,{method,data,headers:{origin:'http://127.0.0.1:5173','x-csrf-token':session.csrfToken,'idempotency-key':crypto.randomUUID()}});
  const body:unknown=await response.json();const code=body&&typeof body==='object'&&'code'in body?String(body.code):'';expect(response.ok(),`${path}: ${response.status()} ${code}`).toBe(true);return body;
}
async function inventory(page:Page){
  const suffix=crypto.randomUUID().slice(0,8);
  const building=BuildingResponseSchema.parse(await write(page,'/buildings',{name:`合成任务楼${suffix}`,keyMode:'NONE'})).building;
  const floor=FloorResponseSchema.parse(await write(page,'/floors',{buildingId:building.id,name:'合成任务层',sortOrder:1})).floor;
  const type=RoomTypeResponseSchema.parse(await write(page,'/room-types',{name:`合成任务型${suffix}`,defaultBedCount:1,genderPolicy:'ANY',referencePriceCents:null})).roomType;
  const room=RoomResponseSchema.parse(await write(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:type.id,kind:'GUEST',number:'合成任务房',bedCount:1,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room;
  return{building,floor,room};
}
async function checkoutTask(page:Page,room:ReturnType<typeof RoomResponseSchema.parse>['room']){
  const draftId=crypto.randomUUID(),memberId=crypto.randomUUID();
  const draft=DraftResponseSchema.parse(await write(page,`/reservation-drafts/${draftId}`,{expectedVersion:0,payload:{source:'FRONT_DESK',mode:'PERSON',during:{from:day(),to:day(2)},contact:null,referrer:null,remarks:'合成清扫前置',members:[{id:memberId,personId:null,name:'合成清扫访客',gender:'MALE',phone:null,document:{action:'CLEAR'}}]}},'PUT')).draft;
  const reservation=ReservationResponseSchema.parse(await write(page,'/reservations',{draftId,draftVersion:draft.version})).reservation;
  const allocated=ReservationResponseSchema.parse(await write(page,`/reservations/${reservation.id}/allocation/commit`,{expectedVersion:reservation.version,placements:[{clientId:crypto.randomUUID(),roomId:room.id,roomVersion:room.version,during:reservation.during,mode:'PERSON',allocationMode:'EXCLUSIVE',memberIds:[memberId]}]})).reservation;
  const stay=allocated.stays[0]!;
  const arrived=StayOperationResponseSchema.parse(await write(page,`/reservations/${reservation.id}/stays/check-in`,{expectedVersion:allocated.version,selections:[{scope:'ROOM',stayId:stay.id,expectedStayVersion:stay.version}],occurrence:{kind:'NOW'}})).reservation;
  const departed=StayOperationResponseSchema.parse(await write(page,`/reservations/${reservation.id}/stays/check-out`,{expectedVersion:arrived.version,selections:[{scope:'ROOM',stayId:stay.id,expectedStayVersion:arrived.stays[0]!.version,returnCardIds:[],capacityDisposition:'RELEASE'}],occurrence:{kind:'NOW'}}));
  expect(departed.cleaningTasks).toHaveLength(1);return departed.cleaningTasks[0]!.id;
}
async function createFromPage(page:Page,fixture:Awaited<ReturnType<typeof inventory>>,type:'MAINTENANCE'|'INSPECTION',closure=false){
  await page.goto('/tasks');await page.getByRole('button',{name:'新建维修或巡房',exact:true}).click();
  await page.getByLabel('任务楼栋',{exact:true}).selectOption(fixture.building.id);await page.getByLabel('任务楼层',{exact:true}).selectOption(fixture.floor.id);await page.getByLabel('任务房间',{exact:true}).selectOption(fixture.room.id);
  await page.getByLabel('任务类型',{exact:true}).selectOption(type);await page.getByLabel('任务说明',{exact:true}).fill(type==='MAINTENANCE'?'合成修复门框':'合成独立巡房');
  if(closure){await page.getByLabel('同时停用房间',{exact:true}).check();await page.getByLabel('停用原因',{exact:true}).fill('合成维修停用');}
}

test('HK-01 HK-03 HK-04 HK-06：真实退房清扫确认可取消，丢响应原编号恢复且房态可入住',async({page})=>{
  await page.setViewportSize({width:360,height:780});await login(page);const fixture=await inventory(page);const taskId=await checkoutTask(page,fixture.room);
  await logout(page);await login(page,'合成保洁');await page.goto('/tasks');
  await page.getByLabel('筛选楼栋',{exact:true}).selectOption(fixture.building.id);await page.getByLabel('筛选楼层',{exact:true}).selectOption(fixture.floor.id);await expect(page.getByTestId('task-list').getByTestId('task-row')).toHaveCount(1);expect(await page.getByTestId('task-list').innerText()).not.toContain('合成清扫访客');
  await page.getByRole('link',{name:'查看任务 →',exact:true}).click();await expect(page.getByTestId('task-room-state')).toContainText('待清扫');
  await page.getByRole('button',{name:'完成任务',exact:true}).click();await expect(page.getByRole('button',{name:'确认完成任务',exact:true})).toBeDisabled();await page.getByRole('button',{name:'返回核对',exact:true}).click();
  expect(TaskResponseSchema.parse(await(await page.request.get(`/api/tasks/${taskId}`)).json()).task.status).toBe('PENDING');
  await page.getByRole('button',{name:'领取任务',exact:true}).click();await expect(page.getByTestId('task-detail')).toContainText('负责员工：合成保洁');await page.getByRole('button',{name:'开始任务',exact:true}).click();await expect(page.getByTestId('task-status')).toHaveText('进行中');
  await page.getByRole('button',{name:'完成任务',exact:true}).click();await page.getByLabel('确认此房清扫已实际完成',{exact:true}).check();
  await page.route(`**/api/tasks/${taskId}/complete`,async route=>{await route.fetch();await route.abort('connectionfailed');},{times:1});await page.getByRole('button',{name:'确认完成任务',exact:true}).click();await expect(page.getByRole('alert')).toContainText('结果待核对');await page.reload();await page.getByRole('button',{name:'用原请求核对',exact:true}).click();
  await expect(page.getByTestId('task-status')).toHaveText('已完成');await expect(page.getByTestId('task-room-state')).toContainText('可入住');await expect(page.getByTestId('task-detail')).toContainText('完成员工：合成保洁');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('HK-05 RES-07：维修创建丢响应按 UUID 找回一次，结束维修只解除关联停用',async({page})=>{
  await login(page);const fixture=await inventory(page);
  await write(page,`/rooms/${fixture.room.id}/closures`,{expectedVersion:fixture.room.version,during:{from:day(),to:day(2)},type:'OTHER',reason:'合成独立停用'});
  await createFromPage(page,fixture,'MAINTENANCE',true);
  await page.getByRole('button',{name:'收起创建表单',exact:true}).click();await expect(page.getByLabel('任务说明',{exact:true})).toBeHidden();await expect(page.getByLabel('任务说明',{exact:true})).toHaveCount(1);
  await page.getByRole('button',{name:'新建维修或巡房',exact:true}).click();await expect(page.getByLabel('任务说明',{exact:true})).toHaveValue('合成修复门框');await expect(page.getByLabel('同时停用房间',{exact:true})).toBeChecked();
  let lostCreates=0;let originalTaskId:string|undefined;
  await page.route('**/api/tasks',async route=>{if(route.request().method()!=='POST'){await route.continue();return;}lostCreates++;const response=await route.fetch();originalTaskId=TaskResponseSchema.parse(await response.json()).task.id;await route.abort('connectionfailed');});
  await page.getByRole('button',{name:'确认创建任务',exact:true}).click();await expect(page.getByRole('alert')).toContainText('结果待核对');expect(lostCreates).toBe(1);expect(originalTaskId).toMatch(/^[0-9a-f-]{36}$/);
  await page.getByRole('button',{name:'收起创建表单',exact:true}).click();await expect(page.getByLabel('任务说明',{exact:true})).toBeHidden();await expect(page.getByRole('button',{name:'用原请求核对',exact:true})).toBeVisible();await page.unroute('**/api/tasks');
  await page.reload();await page.getByRole('button',{name:'用原请求核对',exact:true}).click();await expect(page.getByRole('heading',{name:'任务详情',exact:true})).toBeVisible();await expect(page).toHaveURL(new RegExp(`/tasks/${originalTaskId}$`));
  const tasks=TaskPageSchema.parse(await(await page.request.get(`/api/tasks?floorId=${fixture.floor.id}&type=MAINTENANCE`)).json()).tasks;expect(tasks).toHaveLength(1);await expect(page.getByTestId('task-room-state')).toContainText('停用');await expect(page.getByRole('button',{name:'取消任务',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'结束维修',exact:true}).click();await page.getByLabel('确认此房维修已实际完成',{exact:true}).check();await page.getByRole('button',{name:'确认完成任务',exact:true}).click();await expect(page.getByTestId('task-status')).toHaveText('已完成');await expect(page.getByTestId('task-room-state')).toContainText('停用');
  const room=RoomResponseSchema.parse(await(await page.request.get(`/api/rooms/${fixture.room.id}`)).json()).room;expect(room.closures.filter(closure=>closure.active)).toHaveLength(1);expect(room.closures.find(closure=>closure.active)?.reason).toBe('合成独立停用');
});

test('HK-03 HK-05 HK-07：巡房可分派后由保洁完成，维修仍只读',async({page})=>{
  await login(page);const fixture=await inventory(page);await createFromPage(page,fixture,'INSPECTION');await expect(page.getByLabel('同时停用房间',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'确认创建任务',exact:true}).click();await expect(page.getByRole('heading',{name:'任务详情',exact:true})).toBeVisible();const inspectionUrl=page.url();await expect(page.getByTestId('task-room-state')).toContainText('可入住');
  await page.getByRole('button',{name:'分派员工',exact:true}).click();await page.getByLabel('负责员工',{exact:true}).selectOption({label:'合成保洁'});await page.getByRole('button',{name:'确认分派',exact:true}).click();await expect(page.getByTestId('task-detail')).toContainText('负责员工：合成保洁');
  const room=RoomResponseSchema.parse(await(await page.request.get(`/api/rooms/${fixture.room.id}`)).json()).room;const repair=TaskResponseSchema.parse(await write(page,'/tasks',{roomId:room.id,expectedRoomVersion:room.version,type:'MAINTENANCE',description:'合成保洁只读维修',closure:null})).task;
  await logout(page);await login(page,'合成保洁');await page.goto(`/tasks/${repair.id}`);await expect(page.getByRole('heading',{name:'任务详情',exact:true})).toBeVisible();await expect(page.getByTestId('task-detail')).toContainText('合成保洁只读维修');await expect(page.getByRole('button',{name:'结束维修',exact:true})).toHaveCount(0);
  await page.goto(inspectionUrl);await page.getByRole('button',{name:'完成任务',exact:true}).click();await page.getByLabel('确认此房巡房已实际完成',{exact:true}).check();await page.getByRole('button',{name:'确认完成任务',exact:true}).click();await expect(page.getByTestId('task-detail')).toContainText('完成员工：合成保洁');await expect(page.getByTestId('task-room-state')).toContainText('可入住');
});

test('HK-02 IAM-04：管理员明确确认解除绑定，原记录保留且网页会话独立',async({page},testInfo)=>{
  const name=testInfo.project.name==='msedge'?'合成前台':'合成保洁';await login(page);await page.goto('/wechat-bindings');const row=page.getByTestId('wechat-binding-list').locator('article').filter({hasText:name}).first();await expect(row).toContainText('已绑定');await row.getByRole('button',{name:'解除微信绑定',exact:true}).click();await expect(page.getByRole('button',{name:'确认解除微信绑定',exact:true})).toBeDisabled();await page.getByLabel('确认解除此员工微信绑定',{exact:true}).check();await page.getByRole('button',{name:'确认解除微信绑定',exact:true}).click();await expect(row).toContainText('已解除');await expect(row.getByRole('button',{name:'解除微信绑定',exact:true})).toHaveCount(0);expect((await page.request.get('/api/session')).status()).toBe(200);
});


test('HK-02：十分钟倒计时按绝对过期时间恢复，归零隐藏旧码并提示重新生成',async({page})=>{
  await page.setViewportSize({width:360,height:780});await login(page);await page.goto('/wechat-bindings');
  await page.getByLabel('邀请员工',{exact:true}).selectOption({label:'合成待授权'});
  const issuedResponse=page.waitForResponse(response=>response.url().endsWith('/api/wechat/invitations')&&response.request().method()==='POST');
  await page.getByRole('button',{name:'生成一次邀请码',exact:true}).click();
  const issued=WechatInvitationResponseSchema.parse(await(await issuedResponse).json());
  await expect(page.getByTestId('wechat-invitation-code')).toBeVisible();
  const row=page.getByTestId('invitation-list').locator(`[data-invitation-id="${issued.invitation.id}"]`);
  await expect(row.getByTestId('invitation-countdown')).toContainText('剩余');
  await page.clock.install({time:new Date(issued.invitation.expiresAt).getTime()-61000});
  await page.reload();await expect(page.getByTestId('wechat-invitation-code')).toHaveCount(0);
  await expect(row.getByTestId('invitation-countdown')).toHaveText(/剩余 0[01]:[0-5][0-9]/);
  await logout(page);await login(page);await page.goto('/wechat-bindings');
  await expect(row.getByTestId('invitation-countdown')).toHaveText(/剩余 0[01]:[0-5][0-9]/);
  await expect(page.getByTestId('wechat-invitation-code')).toHaveCount(0);
  await page.clock.fastForward(61000);
  await expect(row).toContainText('已过期');await expect(row.getByTestId('invitation-countdown')).toContainText('00:00');
  await expect(row).toContainText('请重新生成邀请码');
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(row).toContainText('已过期');
  await page.route('**/api/wechat/invitations',async route=>{
    if(route.request().method()!=='POST'){await route.continue();return;}
    const response=await route.fetch();await page.clock.setSystemTime(Date.now());await route.fulfill({response});
  },{times:1});
  await row.getByRole('button',{name:'重新生成邀请码',exact:true}).click();
  await expect(page.getByTestId('wechat-invitation-code')).toBeVisible();
  await expect(row).toContainText('已撤销');
  const newer=page.getByTestId('invitation-list').locator('article').filter({hasText:'合成待授权'}).first();
  await expect(newer.getByTestId('invitation-countdown')).toContainText('剩余');
  await page.clock.setSystemTime(Date.now()+601000);await page.clock.fastForward(1000);
  await expect(page.getByTestId('wechat-invitation-code')).toHaveCount(0);
  await expect(page.getByTestId('invitation-expired-help')).toContainText('请重新生成邀请码');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
