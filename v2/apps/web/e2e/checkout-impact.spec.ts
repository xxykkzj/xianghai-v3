import {expect,test,type Page,type Browser} from '@playwright/test';
import {ApiErrorSchema,DraftResponseSchema,ReservationResponseSchema,RoomCheckoutsResponseSchema,DepartureDevicePreviewResponseSchema,RoomCheckoutPreviewSchema,StayOperationResponseSchema,StaffDeviceCommandResponseSchema} from '@hms/contracts';
import {reportLogin,reportWrite} from './helpers/reports';
import {commandFixture,createIssueFromUI,written} from './command-fixtures';
import {riskDay,riskLatest,riskPlacement,riskCards,riskWrite} from './card-risk-fixtures';

async function futureCardFixture(page:Page,browser:Browser){
 const f=await commandFixture(page,browser),front=f.staff;
 try{
  const firstId=await createIssueFromUI(f,'1'),firstLease=await f.claim(firstId);
  await f.report(firstId,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(firstLease,'SYNTH-LEAVING-'+crypto.randomUUID())]});
  const current=await riskLatest(front,f.order.id);
  const active=StayOperationResponseSchema.parse(await reportWrite(front,'/reservations/'+current.id+'/stays/check-in',{expectedVersion:current.version,selections:[{scope:'ROOM',stayId:current.stays[0]!.id,expectedStayVersion:current.stays[0]!.version}],occurrence:{kind:'NOW'}})).reservation;
  const draft=DraftResponseSchema.parse(await reportWrite(front,'/reservation-drafts/'+crypto.randomUUID(),{expectedVersion:0,payload:{source:'FRONT_DESK',mode:'PERSON',team:null,during:{from:riskDay(4),to:riskDay(6)},contact:null,referrer:null,remarks:'合成未来预约预制卡',members:[{id:crypto.randomUUID(),personId:null,name:'合成未来访客',gender:'MALE',phone:null,document:{action:'CLEAR'}}]}},'PUT')).draft;
  const future=ReservationResponseSchema.parse(await reportWrite(front,'/reservations',{draftId:draft.id,draftVersion:draft.version})).reservation;
  const placed=ReservationResponseSchema.parse(await reportWrite(front,'/reservations/'+future.id+'/allocation/commit',await riskPlacement(front,future,f.room.id))).reservation;
  const futureId=await createIssueFromUI({...f,order:placed},'1'),futureLease=await f.claim(futureId);
  await f.report(futureId,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(futureLease,'SYNTH-FUTURE-'+crypto.randomUUID())]});
  const futureCard=(await riskCards(front,future.id))[0]!;expect(futureCard.state).toBe('ISSUED');expect((await riskLatest(front,future.id)).stays[0]?.status).toBe('RESERVED');
  const departure={expectedVersion:active.version,selections:[{scope:'ROOM',stayId:active.stays[0]!.id,expectedStayVersion:active.stays[0]!.version,returnCardIds:[],capacityDisposition:'RELEASE'}],occurrence:{kind:'NOW'}};
  return{...f,futureId:future.id,futureCard,departure};
 }catch(error){await f.close();throw error;}
}
async function complete(f:Awaited<ReturnType<typeof futureCardFixture>>){
 const pending=RoomCheckoutsResponseSchema.parse(await(await f.staff.request.get('/api/rooms/'+f.room.id+'/checkout-intents')).json()).intents[0]!;
 expect(pending.state).toBe('PENDING');const lease=await f.claim(pending.commandId!);expect(lease.payload).toEqual({kind:'CHECKOUT',lockCode:f.room.lockCode});
 await f.report(lease.id,{kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});expect((await riskCards(f.staff,f.futureId))[0]?.state).toBe('REVOKED');expect((await f.cards())[0]?.state).toBe('REVOKED');
 expect((await riskLatest(f.staff,f.futureId)).stays[0]?.status).toBe('RESERVED');
}

test('KEY-09 R1：离店明确未来预约卡影响，同数量卡变更拒旧确认并重新确认后才整房注销',async({page,browser},info)=>{
 await reportLogin(page);const f=await futureCardFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',e=>errors.push(e.message));
 try{
  await test.step('没有影响确认时真实接口拒绝且实际住宿保留',async()=>{
   const response=await riskWrite(front,'/reservations/'+f.order.id+'/stays/check-out',{...f.departure,deviceCheckouts:[{roomId:f.room.id,deskId:f.desk.id}]});
   expect(response.status()).toBe(409);expect(ApiErrorSchema.parse(await response.json()).code).toBe('ROOM_CHECKOUT_CONFIRMATION_REQUIRED');expect((await riskLatest(front,f.order.id)).stays[0]?.status).toBe('IN_HOUSE');
  });
  let snapshot='';
  await test.step('实际预览显示未来预约卡并默认不确认',async()=>{
   await front.goto('/reservations/'+f.order.id);const preview=front.waitForResponse(r=>r.url().endsWith('/departure-device-preview'));
   await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('button',{name:'办理退房',exact:true}).click();
   const data=DepartureDevicePreviewResponseSchema.parse(await(await preview).json());expect(data.rooms[0]?.impact).toMatchObject({otherStayCardCount:1,unboundCardCount:0});snapshot=data.rooms[0]!.impact.snapshot;
   await expect(front.getByTestId('room-checkout-impact')).toContainText('本房还有 1 张其他住宿已做好的卡');await expect(front.getByTestId('room-checkout-impact')).toContainText('需要重新制卡');
   await front.getByLabel(f.room.number+'整房退房桌位',{exact:true}).selectOption(f.desk.id);
   const confirmation=front.getByRole('checkbox',{name:'确认'+f.room.number+'离店后整房门锁退房',exact:true});await expect(confirmation).not.toBeChecked();await confirmation.check();
  });
  await test.step('真实卡版本改变后相同数量也撤销旧确认',async()=>{
   await reportWrite(page,'/key-cards/'+f.futureCard.id+'/record-lost',{expectedVersion:f.futureCard.version,reason:'合成未来预约卡遗失核对',occurrence:{kind:'NOW'}});
   const failed=front.waitForResponse(r=>r.url().endsWith('/stays/check-out')&&r.request().method()==='POST');await front.getByRole('button',{name:'确认办理退房',exact:true}).click();const response=await failed;
   expect(response.status()).toBe(409);expect(ApiErrorSchema.parse(await response.json()).code).toBe('ROOM_CHECKOUT_CONFIRMATION_STALE');expect(response.request().postDataJSON()).toMatchObject({deviceCheckouts:[{impactConfirmation:{snapshot,confirmed:true}}]});
   await expect(front.getByRole('checkbox',{name:'确认'+f.room.number+'离店后整房门锁退房',exact:true})).not.toBeChecked();await expect(front.getByTestId('room-checkout-impact')).toContainText('本房还有 1 张其他住宿已做好的卡');
   expect((await riskLatest(front,f.order.id)).stays[0]?.status).toBe('IN_HOUSE');expect((await riskCards(front,f.futureId))[0]?.state).toBe('LOST');
  });
  await test.step('360px明确重看并确认最新影响后真实执行',async()=>{
   await front.setViewportSize({width:360,height:780});expect(await front.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))).toEqual({width:360,scroll:360});await front.screenshot({path:'.runtime/m8-r1-web/departure-impact-'+info.project.name+'.png',fullPage:true});
   await front.getByRole('checkbox',{name:'确认'+f.room.number+'离店后整房门锁退房',exact:true}).check();const submitted=front.waitForResponse(r=>r.url().endsWith('/stays/check-out')&&r.request().method()==='POST');await front.getByRole('button',{name:'确认办理退房',exact:true}).click();const response=await submitted;expect(response.status()).toBe(200);expect(response.request().postDataJSON().deviceCheckouts[0].impactConfirmation.snapshot).not.toBe(snapshot);
   await complete(f);expect(errors).toEqual([]);expect(await front.evaluate(()=>JSON.stringify({...sessionStorage,...localStorage}))).not.toMatch(/impactConfirmation|otherStayCardCount|SYNTH-FUTURE/);
  });
 }finally{await f.close();}
});

test('KEY-09 R1：保留待办后整房面板仍显示未来预约卡并把影响确认带入排队',async({page,browser},info)=>{
 await reportLogin(page);const f=await futureCardFixture(page,browser),front=f.staff;
 try{
  await reportWrite(front,'/reservations/'+f.order.id+'/stays/check-out',f.departure);
  const ready=front.waitForResponse(r=>r.url().endsWith('/lock-checkout-preview'));await front.goto('/room-lock-checkout/'+f.room.id);const preview=RoomCheckoutPreviewSchema.parse(await(await ready).json());expect(preview.impact).toMatchObject({otherStayCardCount:1,unboundCardCount:0});
  await expect(front.getByTestId('room-checkout-impact')).toContainText('本房还有 1 张其他住宿已做好的卡');await front.getByRole('button',{name:'为此待办选择桌位',exact:true}).click();await front.getByLabel('整房退房桌位',{exact:true}).selectOption(f.desk.id);
  const send=front.getByRole('button',{name:'提交设备整房退房',exact:true});await expect(send).toBeDisabled();
  await front.setViewportSize({width:360,height:780});expect(await front.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))).toEqual({width:360,scroll:360});await front.screenshot({path:'.runtime/m8-r1-web/room-impact-'+info.project.name+'.png',fullPage:true});
  await front.getByRole('checkbox',{name:'已核对房间无人在住及选定桌位，确认提交一次整房门锁退房',exact:true}).check();const submitted=front.waitForResponse(r=>r.url().endsWith('/dispatch')&&r.request().method()==='POST');await send.click();const response=await submitted;
  expect(response.status()).toBe(200);expect(response.request().postDataJSON()).toMatchObject({impactConfirmation:{snapshot:preview.impact.snapshot,confirmed:true}});await complete(f);
 }finally{await f.close();}
});


test('KEY-09 R1：领取前影响变化取消旧命令，重新预览确认后新建待办而不复活旧命令',async({page,browser})=>{
 await reportLogin(page);const f=await futureCardFixture(page,browser),front=f.staff;
 try{
  await reportWrite(front,'/reservations/'+f.order.id+'/stays/check-out',f.departure);await front.goto('/room-lock-checkout/'+f.room.id);
  await front.getByRole('button',{name:'为此待办选择桌位',exact:true}).click();await front.getByLabel('整房退房桌位',{exact:true}).selectOption(f.desk.id);
  await front.getByRole('checkbox',{name:'已核对房间无人在住及选定桌位，确认提交一次整房门锁退房',exact:true}).check();
  const firstSubmission=front.waitForResponse(r=>r.url().endsWith('/dispatch')&&r.request().method()==='POST');await front.getByRole('button',{name:'提交设备整房退房',exact:true}).click();const first=await firstSubmission;expect(first.status()).toBe(200);
  const readIntents=async()=>RoomCheckoutsResponseSchema.parse(await(await front.request.get('/api/rooms/'+f.room.id+'/checkout-intents')).json()).intents;
  const original=(await readIntents())[0]!;expect(original.state).toBe('PENDING');
  await reportWrite(page,'/key-cards/'+f.futureCard.id+'/record-lost',{expectedVersion:f.futureCard.version,reason:'合成排队后重新发现未来卡遗失',occurrence:{kind:'NOW'}});
  const read=StaffDeviceCommandResponseSchema.parse(await reportWrite(front,'/device-commands',{kind:'READ',deskId:f.desk.id})).command;
  const lease=await f.claim(read.id);expect(lease.payload.kind).toBe('READ');await f.report(read.id,{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{chipSerial:f.futureCard.chipSerial!,lockCode:f.room.lockCode!,validFrom:f.futureCard.validFrom,validUntil:f.futureCard.validUntil}});
  const cancelled=(await readIntents()).find(row=>row.id===original.id)!;expect(cancelled).toMatchObject({state:'CANCELLED',retryable:true,replacementIntentId:null});
  expect(await f.command(original.commandId!)).toMatchObject({state:'FAILED',claimedAt:null,result:null,businessError:'ROOM_CHECKOUT_CONFIRMATION_STALE'});
  await front.getByRole('button',{name:'刷新整房记录',exact:true}).click();await expect(front.getByTestId('room-checkout-impact')).toContainText('本房还有 1 张其他住宿已做好的卡');
  await front.getByRole('button',{name:'重新核对并新建待办',exact:true}).click();await front.getByLabel('整房退房桌位',{exact:true}).selectOption(f.desk.id);const send=front.getByRole('button',{name:'提交设备整房退房',exact:true});await expect(send).toBeDisabled();
  await front.getByRole('checkbox',{name:'已核对房间无人在住及选定桌位，确认提交一次整房门锁退房',exact:true}).check();const secondSubmission=front.waitForResponse(r=>r.url().endsWith('/dispatch')&&r.request().method()==='POST');await send.click();const second=await secondSubmission;expect(second.status()).toBe(200);
  expect(second.request().headers()['idempotency-key']).not.toBe(first.request().headers()['idempotency-key']);expect(second.request().postDataJSON().impactConfirmation.snapshot).not.toBe(first.request().postDataJSON().impactConfirmation.snapshot);
  const all=await readIntents(),replacement=all.find(row=>row.previousIntentId===original.id)!;expect(replacement).toMatchObject({state:'PENDING',retryable:false});expect(replacement.id).not.toBe(original.id);expect(replacement.commandId).not.toBe(original.commandId);expect(all.find(row=>row.id===original.id)).toMatchObject({state:'CANCELLED',retryable:false,replacementIntentId:replacement.id});
  await expect(front.getByRole('button',{name:'重新核对并新建待办',exact:true})).toHaveCount(0);
  const checkout=await f.claim(replacement.commandId!);expect(checkout.payload.kind).toBe('CHECKOUT');await f.report(checkout.id,{kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});expect((await riskCards(front,f.futureId))[0]?.state).toBe('REVOKED');expect((await readIntents()).find(row=>row.id===original.id)?.state).toBe('CANCELLED');
 }finally{await f.close();}
});
