import {expect,test} from '@playwright/test';
import {RoomCheckoutResponseSchema,RoomCheckoutsResponseSchema,StayOperationResponseSchema} from '@hms/contracts';
import {reportLogin,reportWrite} from './helpers/reports';
import {riskSetup,riskCards,riskLatest} from './card-risk-fixtures';
import {commandFixture,createIssueFromUI,written} from './command-fixtures';
test('KEY-09：前台整房人工确认遇卡变化须重勾，丢响应刷新回执不重复注销',async({page,browser},info)=>{
 await reportLogin(page);const fixture=await riskSetup(page,info.project.name==='chromium'?'981101':'981201'),front=await browser.newPage(),errors:string[]=[];
 front.on('pageerror',error=>errors.push(error.message));
 try{
  await reportLogin(front,'合成前台');await front.setViewportSize({width:360,height:780});await front.goto('/key-cards?stay='+fixture.card.stayId);
  const cardRow=front.getByTestId('key-card-'+fixture.card.id),expand=cardRow.getByRole('button',{name:/^(展开|收起)$/}),detailId=await expand.getAttribute('aria-controls');
  expect(detailId).toBeTruthy();await expand.click();await expect(expand).toHaveAttribute('aria-expanded','true');
  const cardDetails=front.locator(`[id="${detailId}"]`);await expect(cardDetails).toBeVisible();await cardDetails.getByRole('link',{name:'房间门锁核对与待办',exact:true}).click();
  await expect(front.getByTestId('room-checkout-card-'+fixture.card.id)).toContainText(fixture.card.printedCardNumber!);
  const confirmation=front.getByRole('checkbox',{name:'已核对上述房间和全部卡片，并已在必达软件实际完成这间房的整房退房',exact:true}),submit=front.getByRole('button',{name:'确认登记整房门锁退房',exact:true});
  await expect(submit).toBeDisabled();await front.getByLabel('整房处理原因',{exact:true}).fill('合成前台已在必达办理整房退房');await confirmation.check();
  await reportWrite(page,'/key-cards/'+fixture.card.id+'/record-lost',{expectedVersion:fixture.card.version,reason:'合成同步发现旧卡遗失',occurrence:{kind:'NOW'}});
  const attempts:Array<{key:string;body:unknown}>=[];front.on('request',request=>{if(request.url().endsWith('/confirm-lock-checkout')&&request.method()==='POST')attempts.push({key:request.headers()['idempotency-key']!,body:request.postDataJSON()});});
  await submit.click();await expect(front.getByRole('alert').filter({hasText:'STALE_VERSION'})).toContainText('STALE_VERSION');await expect(confirmation).not.toBeChecked();await expect(front.getByTestId('room-checkout-card-'+fixture.card.id)).toContainText('遗失');
  expect(await front.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))).toEqual({width:360,scroll:360});await front.screenshot({path:'.runtime/m8-room-checkout-web/stale-mobile-'+info.project.name+'.png',fullPage:true});
  await front.getByLabel('整房处理原因',{exact:true}).fill('合成核对新遗失记录后已完成整房退房');await confirmation.check();
  await front.route('**/confirm-lock-checkout',async route=>{const response=await route.fetch();expect(response.status()).toBe(200);expect(RoomCheckoutResponseSchema.parse(await response.json()).intent.completionKind).toBe('MANUAL');await route.abort('connectionfailed');},{times:1});
  await submit.click();await expect(front.getByRole('alert').filter({hasText:'结果待核对'})).toContainText('结果待核对');expect(attempts).toHaveLength(2);expect(attempts[0]!.key).not.toBe(attempts[1]!.key);
  expect(await front.evaluate(()=>JSON.stringify({...sessionStorage,...localStorage}))).not.toMatch(/snapshot|confirmedPerformed|合成核对新遗失/);
  await front.reload();await front.getByRole('button',{name:'用原请求核对',exact:true}).click();await expect(front.getByRole('heading',{name:'整房门锁退房已确认',exact:true})).toBeVisible();expect(attempts).toHaveLength(2);
  expect((await riskCards(page,fixture.old.id))[0]?.state).toBe('REVOKED');expect(errors).toEqual([]);
 }finally{await front.close();}
});

for(const outcome of ['SUCCESS','UNKNOWN'] as const)test('KEY-09：设备最后离店无桌位保留待办，显式排队后 '+outcome+' 如实展示',async({page,browser},info)=>{
 await reportLogin(page);const f=await commandFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',error=>errors.push(error.message));
 try{
  const issueId=await createIssueFromUI(f,'1'),lease=await f.claim(issueId);await f.report(issueId,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(lease,'SYNTH-ROOM-'+info.project.name+'-'+outcome)]});
  let current=await riskLatest(front,f.order.id);current=StayOperationResponseSchema.parse(await reportWrite(front,'/reservations/'+current.id+'/stays/check-in',{expectedVersion:current.version,selections:[{scope:'ROOM',stayId:current.stays[0]!.id,expectedStayVersion:current.stays[0]!.version}],occurrence:{kind:'NOW'}})).reservation;
  await front.goto('/room-lock-checkout/'+f.room.id);await expect(front.getByText('这间房仍有人在住，不能办理整房门锁退房。请仅逐张处理需要收回的卡。',{exact:true})).toBeVisible();await expect(front.getByRole('button',{name:'确认登记整房门锁退房',exact:true})).toHaveCount(0);
  const departed=StayOperationResponseSchema.parse(await reportWrite(front,'/reservations/'+current.id+'/stays/check-out',{expectedVersion:current.version,selections:[{scope:'ROOM',stayId:current.stays[0]!.id,expectedStayVersion:current.stays[0]!.version,returnCardIds:[],capacityDisposition:'RELEASE'}],occurrence:{kind:'NOW'}}));expect(departed.reservation.stays[0]?.status).toBe('CHECKED_OUT');
  await front.getByRole('button',{name:'刷新整房记录',exact:true}).click();await expect(front.getByRole('heading',{name:'待选择桌位',exact:true})).toBeVisible();await front.getByRole('button',{name:'为此待办选择桌位',exact:true}).click();await front.getByLabel('整房退房桌位',{exact:true}).selectOption(f.desk.id);
  const send=front.getByRole('button',{name:'提交设备整房退房',exact:true});await expect(send).toBeDisabled();await front.getByRole('checkbox',{name:'已核对房间无人在住及选定桌位，确认提交一次整房门锁退房',exact:true}).check();await send.click();await expect(front.getByRole('heading',{name:'已排队，尚未执行',exact:true})).toBeVisible();
  const pending=RoomCheckoutsResponseSchema.parse(await(await front.request.get('/api/rooms/'+f.room.id+'/checkout-intents')).json()).intents[0]!;expect(pending.commandId).not.toBeNull();const checkout=await f.claim(pending.commandId!);expect(checkout.payload).toEqual({kind:'CHECKOUT',lockCode:f.room.lockCode});
  await f.report(checkout.id,{kind:'CHECKOUT',outcome,errorCode:outcome==='UNKNOWN'?'NETWORK_TIMEOUT':null});await front.getByRole('button',{name:'刷新整房记录',exact:true}).click();
  if(outcome==='SUCCESS'){await expect(front.getByRole('heading',{name:'整房门锁退房已确认',exact:true})).toBeVisible();expect((await f.cards())[0]?.state).toBe('REVOKED');}
  else{await expect(front.getByRole('heading',{name:'结果未知，请先核对',exact:true})).toBeVisible();await expect(front.getByRole('button',{name:'为此待办选择桌位',exact:true})).toHaveCount(0);await expect(front.getByRole('button',{name:'确认登记整房门锁退房',exact:true})).toHaveCount(0);expect((await f.cards())[0]?.state).toBe('ISSUED');}
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
