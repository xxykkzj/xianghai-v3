import {expect,test} from '@playwright/test';
import {StaffDeviceCommandResponseSchema} from '@hms/contracts';
import {reportLogin} from './helpers/reports';
import {commandFixture,createIssueFromUI,written} from './command-fixtures';
test('KEY-04 KEY-07 DEV-03：前台批量制卡丢创建响应恢复，部分成功保留逐卡事实、只补所需数量',async({page,browser},info)=>{
 await reportLogin(page);const f=await commandFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',error=>errors.push(error.message));
 try{
  await front.setViewportSize({width:360,height:780});await front.goto('/reservations/'+f.order.id);await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('link',{name:'设备制卡与补发',exact:true}).click();
  await front.getByLabel('操作桌位',{exact:true}).selectOption(f.desk.id);await expect(front.getByLabel('制卡数量',{exact:true})).toHaveValue('1');await front.getByLabel('制卡数量',{exact:true}).fill('3');await front.getByRole('checkbox').check();
  let originalId='',originalKey='',creates=0;
  front.on('request',request=>{if(request.url().endsWith('/api/device-commands')&&request.method()==='POST')creates++;});
  await front.route('**/api/device-commands',async route=>{originalKey=route.request().headers()['idempotency-key']!;const response=await route.fetch();expect(response.status()).toBe(201);originalId=StaffDeviceCommandResponseSchema.parse(await response.json()).command.id;await route.abort('connectionfailed');},{times:1});
  await front.getByRole('button',{name:'提交制卡命令',exact:true}).click();await expect(front.getByRole('alert')).toContainText('结果待核对');
  const storage=await front.evaluate(()=>JSON.stringify({...sessionStorage,...localStorage}));expect(storage).toContain(originalKey);expect(storage).not.toMatch(/chipSerial|clientSecret|pairingCode|expectedStayVersion/);
  await front.reload();await front.getByRole('button',{name:'用原请求核对',exact:true}).click();await expect(front).toHaveURL(new RegExp('/device-commands/'+originalId+'$'));expect(creates).toBe(1);
  const lease=await f.claim(originalId);expect(lease.payload).toMatchObject({kind:'ISSUE',amount:3,issueKind:'NEW'});
  const first=written(lease,'00aBc-SYNTH-'+info.project.name+'-A'),second=written(lease,'00DeF-SYNTH-'+info.project.name+'-B');
  await f.report(originalId,{kind:'ISSUE',outcome:'FAILED',errorCode:'DUPLICATE_CARD',cards:[first,second]});await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();
  await expect(front.getByTestId('command-card-counts')).toContainText('已确认 2 张');await expect(front.getByTestId('command-card-counts')).toContainText('本批未写成 1 张');await expect(front.getByTestId('device-command-result')).toContainText('换一张卡');
  await expect(front.getByTestId('physical-card-0')).toContainText(first.chipSerial);await expect(front.getByTestId('physical-card-1')).toContainText(second.chipSerial);expect(await f.cards()).toHaveLength(2);
  expect(await front.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))).toEqual({width:360,scroll:360});
  await front.screenshot({path:'.runtime/m8-command-web/partial-mobile-'+info.project.name+'.png',fullPage:true});
  await front.getByRole('link',{name:'另行填写需要补发的数量',exact:true}).click();await expect(front.getByLabel('制卡数量',{exact:true})).toHaveValue('1');await front.getByRole('checkbox').check();await front.getByRole('button',{name:'提交制卡命令',exact:true}).click();
  await expect(front).not.toHaveURL(new RegExp(originalId));await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/);const secondId=front.url().split('/').at(-1)!;expect(creates).toBe(2);
  const copy=await f.claim(secondId);expect(copy.payload).toMatchObject({kind:'ISSUE',amount:1,issueKind:'COPY'});await f.report(secondId,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(copy,'00fEd-SYNTH-'+info.project.name+'-C')]});
  await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();await expect(front.getByTestId('device-command-result')).toContainText('已应用到住宿房卡记录');
  const cards=await f.cards();expect(cards).toHaveLength(3);expect(cards.filter(card=>card.issueKind==='NEW')).toHaveLength(2);expect(cards.filter(card=>card.issueKind==='COPY')).toHaveLength(1);expect(cards.every(card=>card.state==='ISSUED'&&card.printedCardNumber===null)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
test('KEY-05：结果未知先真实读卡补登记，再明确未核实数允许另发，原未知历史不变',async({page,browser},info)=>{
 await reportLogin(page);const f=await commandFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',error=>errors.push(error.message));
 try{
  let creates=0;front.on('request',request=>{if(request.url().endsWith('/api/device-commands')&&request.method()==='POST')creates++;});
  const id=await createIssueFromUI(f,'2'),lease=await f.claim(id);await f.report(id,{kind:'ISSUE',outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT',cards:[]});
  await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();await expect(front.getByTestId('command-reconciliation')).toBeVisible();await expect(front.getByTestId('command-card-counts')).toContainText('尚未核实 2 张');expect(creates).toBe(1);
  await front.getByRole('button',{name:'发起核对读卡',exact:true}).click();await expect(front).toHaveURL(/\?read=[a-f0-9-]{36}$/);const readId=new URL(front.url()).searchParams.get('read')!,readLease=await f.claim(readId);expect(readLease.payload.kind).toBe('READ');
  const physical=written(lease,'00aBc-SYNTH-'+info.project.name+'-RECOVERED');if(lease.payload.kind!=='ISSUE')throw new Error('Expected issue');
  await f.report(readId,{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...physical,lockCode:lease.payload.lockCode}});await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();
  const panel=front.getByTestId('command-reconciliation');await expect(panel.getByTestId('read-card-facts')).toContainText(physical.chipSerial);await panel.getByLabel('核对与处理原因',{exact:true}).fill('合成逐张读取后补登记');
  await expect(panel.getByRole('button',{name:'确认补登记此读卡',exact:true})).toBeDisabled();await panel.getByRole('checkbox').check();await panel.getByRole('button',{name:'确认补登记此读卡',exact:true}).click();
  await expect(panel).toContainText('此读卡已补登记');await expect(panel.getByRole('checkbox')).not.toBeChecked();expect((await f.command(id)).state).toBe('UNKNOWN');expect(await f.cards()).toHaveLength(1);expect(creates).toBe(2);
  await panel.getByLabel('确认核对范围，允许另外发卡',{exact:true}).check();await panel.getByLabel('再次输入未核实张数',{exact:true}).fill('1');await panel.getByLabel('核对与处理原因',{exact:true}).fill('合成仍有一张未核实，已人工处理实体风险');await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:'确认允许另行发卡',exact:true}).click();await expect(front.getByTestId('command-reissue-allowed')).toContainText('系统没有自动重发');
  const saved=await f.command(id);expect(saved).toMatchObject({state:'UNKNOWN',confirmedCardCount:1,unverifiedCardCount:1,allowedReissue:true});expect(saved.reconciliations.map(row=>row.decision)).toEqual(['REGISTER_CARD','ALLOW_REISSUE']);expect(creates).toBe(2);
  await front.reload();await expect(front.getByTestId('command-reissue-allowed')).toBeVisible();expect(await front.evaluate(()=>JSON.stringify({...sessionStorage,...localStorage}))).not.toContain(physical.chipSerial);expect(creates).toBe(2);expect(errors).toEqual([]);
 }finally{await f.close();}
});
test('KEY-08 DEV-05：前台读取芯片后逐张注销只收回目标卡，管理员不能读取他人命令',async({page,browser},info)=>{
 await reportLogin(page);const f=await commandFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',error=>errors.push(error.message));
 try{
  const issueId=await createIssueFromUI(f,'2'),lease=await f.claim(issueId);const first=written(lease,'00aBc-SYNTH-'+info.project.name+'-RETURN'),second=written(lease,'00aBc-SYNTH-'+info.project.name+'-REMAIN');await f.report(issueId,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[first,second]});
  await front.goto('/devices');await front.getByTestId('desk-'+f.desk.id).getByRole('link',{name:'读取此桌位的房卡',exact:true}).click();await front.getByRole('checkbox').check();await front.getByRole('button',{name:'提交读卡命令',exact:true}).click();await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/);
  const readId=front.url().split('/').at(-1)!;await f.claim(readId);if(lease.payload.kind!=='ISSUE')throw new Error('Expected issue');await f.report(readId,{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...first,lockCode:lease.payload.lockCode}});await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();await expect(front.getByTestId('read-card-facts')).toContainText(first.chipSerial);
  expect((await page.request.get('/api/device-commands/'+readId)).status()).toBe(404);
  const cards=await f.cards(),target=cards.find(card=>card.chipSerial===first.chipSerial)!;await front.goto('/key-cards?stay='+target.stayId);await front.getByTestId('key-card-'+target.id).getByRole('link',{name:'用设备逐张注销收卡',exact:true}).click();await front.getByLabel('操作桌位',{exact:true}).selectOption(f.desk.id);await front.getByRole('checkbox').check();await front.getByRole('button',{name:'提交逐张注销命令',exact:true}).click();await expect(front).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/);
  const disableId=front.url().split('/').at(-1)!,disable=await f.claim(disableId);expect(disable.payload).toEqual({kind:'DISABLE',chipSerial:first.chipSerial});await f.report(disableId,{kind:'DISABLE',outcome:'SUCCESS',errorCode:null,chipSerial:first.chipSerial});await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();await expect(front.getByTestId('device-card-returned')).toContainText('已收回');
  const after=await f.cards();expect(after.find(card=>card.id===target.id)?.state).toBe('RETURNED');expect(after.find(card=>card.chipSerial===second.chipSerial)?.state).toBe('ISSUED');expect(errors).toEqual([]);
 }finally{await f.close();}
});
