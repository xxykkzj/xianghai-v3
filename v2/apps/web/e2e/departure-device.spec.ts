import {expect,test,type Browser,type Page} from '@playwright/test';
import {BuildingResponseSchema,FloorResponseSchema,RoomResponseSchema,RoomCheckoutsResponseSchema,StayOperationResponseSchema,ReservationResponseSchema} from '@hms/contracts';
import {reportLogin,reportWrite} from './helpers/reports';
import {commandFixture,createIssueFromUI,written} from './command-fixtures';
import {acknowledgeSetupRisk,riskDay,riskLatest,riskOrder,riskPlacement} from './card-risk-fixtures';
import {syntheticPrintedCardNumber} from './card-fixtures';

async function occupied(page:Page,browser:Browser,options:{source?:'FRONT_DESK'|'TEAM';shared?:boolean}={}){
 const f=await commandFixture(page,browser,options),id=await createIssueFromUI(f,'1'),lease=await f.claim(id);
 await f.report(id,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(lease,'SYNTH-DEPARTURE-'+crypto.randomUUID())]});
 const current=await riskLatest(f.staff,f.order.id);StayOperationResponseSchema.parse(await reportWrite(f.staff,'/reservations/'+current.id+'/stays/check-in',{expectedVersion:current.version,selections:[{scope:'ROOM',stayId:current.stays[0]!.id,expectedStayVersion:current.stays[0]!.version}],occurrence:{kind:'NOW'}}));
 return f;
}
async function intents(f:Awaited<ReturnType<typeof commandFixture>>){return RoomCheckoutsResponseSchema.parse(await(await f.staff.request.get('/api/rooms/'+f.room.id+'/checkout-intents')).json()).intents;}
async function selectDeparture(f:Awaited<ReturnType<typeof commandFixture>>){const page=f.staff;await page.getByLabel(f.room.number+'整房退房桌位',{exact:true}).selectOption(f.desk.id);await page.getByRole('checkbox',{name:'确认'+f.room.number+'离店后整房门锁退房',exact:true}).check();}
async function completeCheckout(f:Awaited<ReturnType<typeof commandFixture>>){const pending=(await intents(f))[0]!;expect(pending.state).toBe('PENDING');expect(pending.deskId).toBe(f.desk.id);const lease=await f.claim(pending.commandId!);expect(lease.payload).toEqual({kind:'CHECKOUT',lockCode:f.room.lockCode});await f.report(lease.id,{kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});expect((await intents(f))[0]?.state).toBe('COMPLETED');}

test('KEY-09：单房最后实际离开可明确选择整房退房，补登不显示，360px登记与设备结果分开',async({page,browser},info)=>{
 await reportLogin(page);const f=await occupied(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',e=>errors.push(e.message));
 try{
  await front.goto('/reservations/'+f.order.id);await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('button',{name:'办理退房',exact:true}).click();
  await expect(front.getByRole('heading',{name:'离店后的整房门锁退房（可选）',exact:true})).toBeVisible();
  await front.getByLabel('补登记过去实际发生的操作',{exact:true}).check();await expect(front.getByTestId('departure-device-panel')).toHaveCount(0);await front.getByLabel('补登记过去实际发生的操作',{exact:true}).uncheck();
  await selectDeparture(f);await front.setViewportSize({width:360,height:780});expect(await front.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))).toEqual({width:360,scroll:360});await front.screenshot({path:'.runtime/m8-departure-device-web/departure-mobile-'+info.project.name+'.png',fullPage:true});
  const result=front.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/stays/check-out'));await front.getByRole('button',{name:'确认办理退房',exact:true}).click();const response=await result;expect(response.status()).toBe(200);expect(response.request().postDataJSON()).toMatchObject({deviceCheckouts:[{roomId:f.room.id,deskId:f.desk.id}]});
  await expect(front.getByTestId('stay-'+f.order.stays[0]!.id)).toContainText('已退房');expect((await f.cards())[0]?.state).toBe('ISSUED');await completeCheckout(f);expect((await f.cards())[0]?.state).toBe('REVOKED');expect(errors).toEqual([]);
 }finally{await f.close();}
});

test('KEY-09：批量真实离店选择离线桌位仍成功，设备保持待办',async({page,browser})=>{
 await reportLogin(page);const f=await occupied(page,browser),front=f.staff;
 try{
  await test.step('离线心跳',()=>f.heartbeat('OFFLINE'));
  await test.step('打开批量退房并选择本房',async()=>{await front.goto('/reservations/'+f.order.id);await front.getByText('按房间批量办理',{exact:true}).click();await front.getByLabel('批量办理类型',{exact:true}).selectOption('CHECK_OUT');await front.getByLabel('选择 '+f.room.number+' 批量办理',{exact:true}).check();});
  await test.step('选择离线桌位',async()=>{await selectDeparture(f);await expect(front.getByTestId('departure-device-panel')).toContainText('此桌位设备尚未就绪');});
  await test.step('真实离店与设备待办',async()=>{await front.getByRole('button',{name:'确认所选房间退房',exact:true}).click();await expect(front.getByTestId('stay-'+f.order.stays[0]!.id)).toContainText('已退房');expect((await intents(f))[0]).toMatchObject({state:'WAITING_DEVICE',deskId:f.desk.id,commandId:null});expect((await f.cards())[0]?.state).toBe('ISSUED');});
 }catch(error){await test.info().attach('safe-underlying-failure',{body:error instanceof Error?error.message:'Unknown failure',contentType:'text/plain'});throw error;}finally{await f.close();}
});

test('KEY-09 TEAM-05：团队先逐张注销原卡，再从用过退房安排整房门锁退房',async({page,browser})=>{
 await reportLogin(page);const f=await occupied(page,browser,{source:'TEAM'}),front=f.staff;
 try{const card=(await f.cards())[0]!;await front.goto('/key-cards?stay='+card.stayId);await front.getByTestId('key-card-'+card.id).getByRole('link',{name:'用设备逐张注销收卡',exact:true}).click();await front.getByLabel('操作桌位',{exact:true}).selectOption(f.desk.id);await front.getByRole('checkbox').check();await front.getByRole('button',{name:'提交逐张注销命令',exact:true}).click();await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/);const disable=await f.claim(front.url().split('/').at(-1)!);await f.report(disable.id,{kind:'DISABLE',outcome:'SUCCESS',errorCode:null,chipSerial:card.chipSerial!});
  await front.goto('/reservations/'+f.order.id);await front.getByTestId('stay-'+card.stayId).getByRole('button',{name:'用过退房',exact:true}).click();await front.getByLabel('团队减房原因',{exact:true}).fill('合成团队实际离店与门锁处理');await selectDeparture(f);await front.getByRole('button',{name:'确认用过退房',exact:true}).click();await expect(front.getByTestId('stay-'+card.stayId)).toContainText('已退房');await completeCheckout(f);
 }finally{await f.close();}
});

test('KEY-07 KEY-09：同房另单首次新制保留原卡，仍有人实际在住时不提示或发送整房退房',async({page,browser})=>{
 await reportLogin(page);const f=await occupied(page,browser,{shared:true}),front=f.staff;
 try{const originalCards=await f.cards();expect(originalCards).toHaveLength(1);expect(originalCards[0]).toMatchObject({stayId:f.order.stays[0]!.id,state:'ISSUED'});
  const second=await riskOrder(page),placement=await riskPlacement(page,second,f.room.id);const placed=ReservationResponseSchema.parse(await acknowledgeSetupRisk(page,'/reservations/'+second.id+'/allocation/commit',{...placement,placements:placement.placements.map(p=>({...p,allocationMode:'SHARED'}))})).reservation;
  const id=await createIssueFromUI({...f,order:placed},'1'),lease=await f.claim(id);expect(lease.payload).toMatchObject({kind:'ISSUE',issueKind:'NEW',amount:1});await f.report(id,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(lease,'SYNTH-SHARED-'+crypto.randomUUID())]});
  expect(await f.cards()).toEqual(originalCards);
  const current=await riskLatest(front,placed.id);await acknowledgeSetupRisk(front,'/reservations/'+placed.id+'/stays/check-in',{expectedVersion:current.version,selections:[{scope:'ROOM',stayId:current.stays[0]!.id,expectedStayVersion:current.stays[0]!.version}],occurrence:{kind:'NOW'}});
  await front.goto('/reservations/'+f.order.id);const preview=front.waitForResponse(r=>r.url().endsWith('/departure-device-preview'));await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('button',{name:'办理退房',exact:true}).click();expect(await(await preview).json()).toEqual({rooms:[]});await expect(front.getByTestId('departure-device-panel')).toHaveCount(0);await front.getByRole('button',{name:'确认办理退房',exact:true}).click();await expect(front.getByTestId('stay-'+f.order.stays[0]!.id)).toContainText('已退房');expect(await intents(f)).toEqual([]);expect((await riskLatest(front,placed.id)).stays[0]?.status).toBe('IN_HOUSE');
 }finally{await f.close();}
});

test('STAY-04：选到设备模式目标房时提示改选，保留原住宿',async({page,browser})=>{
 await reportLogin(page);
 const f=await occupied(page,browser),front=f.staff;
 try{
  const target=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{
   buildingId:f.room.buildingId,floorId:f.room.floorId,roomTypeId:f.room.roomTypeId,kind:'GUEST',number:'合成设备目标',
   bedCount:3,genderPolicyOverride:null,lockCode:'SYNTH-'+crypto.randomUUID(),tags:[],position:null,
  })).room;
  await front.goto('/reservations/'+f.order.id);
  await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('button',{name:'换房',exact:true}).click();
  await front.getByLabel('目标房间',{exact:true}).selectOption(target.id);
  await expect(front.getByText('暂不支持换到设备模式的房间',{exact:false})).toBeVisible();
  await expect(front.getByRole('button',{name:/核查换房|确认换房/})).toHaveCount(0);
  expect((await riskLatest(front,f.order.id)).stays).toMatchObject([{roomId:f.room.id,status:'IN_HOUSE'}]);
 }finally{await f.close();}
});

for(const mode of ['NONE','MANUAL'] as const)test('KEY-08 KEY-09：设备源房换到'+mode+'目标时可选整房退房且桌位变化重新核查',async({page,browser},info)=>{
 await reportLogin(page);const f=await occupied(page,browser),front=f.staff;
 try{const building=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:'合成换房去向'+crypto.randomUUID().slice(0,8),keyMode:mode})).building;const floor=FloorResponseSchema.parse(await reportWrite(page,'/floors',{buildingId:building.id,name:'合成目标层',sortOrder:1})).floor;const target=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:f.room.roomTypeId,kind:'GUEST',number:'合成离店目标',bedCount:3,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room;
  await front.goto('/reservations/'+f.order.id);await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('button',{name:'换房',exact:true}).click();await front.getByLabel('目标房间',{exact:true}).selectOption(target.id);await front.getByLabel('办理原因',{exact:true}).fill('合成原设备房实际换出');
  if(mode==='MANUAL'){await front.getByLabel('卡面印刷号码',{exact:true}).fill(syntheticPrintedCardNumber(info,81));await front.getByLabel('有效期开始（北京时间）',{exact:true}).fill(riskDay()+'T00:00');await front.getByLabel('有效期结束（北京时间）',{exact:true}).fill(riskDay(3)+'T12:00');await front.getByLabel('已在必达软件完成制卡并核对有效期',{exact:true}).check();}
  await front.getByRole('button',{name:'核查换房',exact:true}).click();await expect(front.getByRole('button',{name:'确认换房',exact:true})).toBeVisible();await selectDeparture(f);await expect(front.getByRole('button',{name:'确认换房',exact:true})).toHaveCount(0);await front.getByRole('button',{name:'核查换房',exact:true}).click();await front.getByRole('button',{name:'确认换房',exact:true}).click();await expect(front.getByTestId('stay-'+f.order.stays[0]!.id)).toContainText('已换房');const after=await riskLatest(front,f.order.id);expect(after.stays.find(s=>s.roomId===target.id)?.status).toBe('IN_HOUSE');await completeCheckout(f);expect((await f.cards())[0]?.state).toBe('REVOKED');
 }finally{await f.close();}
});

test('KEY-06：设备续住明确旧卡不自动延期并从新日期发卡入口继续',async({page,browser})=>{
 await reportLogin(page);const f=await occupied(page,browser),front=f.staff;
 try{const old=(await f.cards())[0]!;await front.goto('/reservations/'+f.order.id);await front.getByTestId('stay-'+old.stayId).getByRole('button',{name:'续住',exact:true}).click();await front.getByLabel('新的离开日期',{exact:true}).fill(riskDay(5));await front.getByLabel('办理原因',{exact:true}).fill('合成续住后重新制卡');await front.getByRole('button',{name:'核查续住',exact:true}).click();await front.getByRole('button',{name:'确认续住',exact:true}).click();const reminder=front.getByTestId('renewed-card-reminder');await expect(reminder).toContainText('不会自动延长实体卡有效期');await expect(reminder).toContainText(riskDay(5));expect((await f.cards()).find(c=>c.id===old.id)?.validUntil).toBe(old.validUntil);await reminder.getByRole('link',{name:'按新离店日重新设备制卡',exact:true}).click();await front.getByLabel('操作桌位',{exact:true}).selectOption(f.desk.id);await front.getByRole('checkbox').check();await front.getByRole('button',{name:'提交制卡命令',exact:true}).click();await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/);const lease=await f.claim(front.url().split('/').at(-1)!);expect(lease.payload).toMatchObject({kind:'ISSUE',issueKind:'COPY',validUntil:new Date(riskDay(5)+'T12:00:00+08:00').toISOString()});await f.report(lease.id,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(lease,'SYNTH-EXTEND-'+crypto.randomUUID())]});expect((await f.cards()).find(c=>c.id===old.id)?.validUntil).toBe(old.validUntil);
 }finally{await f.close();}
});
