import {expect,test,type Page} from '@playwright/test';
import type {DeviceCommandLease} from '@hms/contracts';
import {reportLogin} from './helpers/reports';
import {commandFixture,createIssueFromUI} from './command-fixtures';
import {deviceMoveFixture} from './device-move-fixtures';

function partial(issue:DeviceCommandLease,chipSerial:string){if(issue.payload.kind!=='ISSUE')throw new Error('Expected ISSUE');return{chipSerial,lockCode:issue.payload.lockCode,validFrom:null,validUntil:issue.payload.validUntil,guestCard:true};}
async function assertReadOnly(page:Page,container:'command-reconciliation'|'move-reconciliation',chip:string){
 const panel=page.getByTestId(container),facts=panel.getByTestId('read-partial-observations');await expect(facts).toContainText(chip);await expect(facts).toContainText('有效期开始：未读到');await expect(facts).toContainText('不能据此补登记或允许另行发卡');await expect(panel.getByTestId('read-card-facts')).toHaveCount(0);await expect(panel.getByRole('radio')).toHaveCount(0);await expect(panel.getByRole('button',{name:/确认补登记|确认允许另行|确认登记到/})).toHaveCount(0);await expect(panel).not.toContainText('本次读取明确未检测到卡');expect(await page.evaluate(()=>JSON.stringify({...sessionStorage,...localStorage}))).not.toContain(chip);
}

test('KEY-02 KEY-05：普通读卡部分观察仅供核对，UNKNOWN及NO_CARD带事实都不能补登记或放行另发',async({page,browser},info)=>{
 await reportLogin(page);const f=await commandFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',error=>errors.push(error.message));
 try{
  const id=await createIssueFromUI(f,'1'),lease=await f.claim(id);await f.report(id,{kind:'ISSUE',outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT',cards:[]});await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();
  for(const outcome of ['UNKNOWN','FAILED'] as const){const previousRead=new URL(front.url()).searchParams.get('read');await front.getByRole('button',{name:'发起核对读卡',exact:true}).click();await expect.poll(()=>new URL(front.url()).searchParams.get('read')).not.toBe(previousRead);await expect(front).toHaveURL(/\?read=[a-f0-9-]{36}$/);const read=new URL(front.url()).searchParams.get('read')!;expect((await f.claim(read)).payload.kind).toBe('READ');const chip='00aBc-SYNTH-OBS-'+info.project.name+'-'+outcome;await f.report(read,{kind:'READ',outcome,errorCode:outcome==='FAILED'?'NO_CARD':'VENDOR_PROTOCOL_INVALID',card:null,observations:[partial(lease,chip)]});await front.getByRole('button',{name:'刷新命令结果',exact:true}).click();await assertReadOnly(front,'command-reconciliation',chip);expect((await f.command(id)).allowedReissue).toBe(false);expect(await f.cards()).toHaveLength(0);}
  await front.setViewportSize({width:360,height:780});expect(await front.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}))).toEqual({width:360,scroll:360});await front.screenshot({path:'.runtime/m8-read-observations-web/partial-mobile-'+info.project.name+'.png',fullPage:true});expect(errors).toEqual([]);
 }finally{await f.close();}
});

test('KEY-02 KEY-05 KEY-08：换房准备部分读卡观察不会获得登记或重发入口',async({page,browser},info)=>{
 await reportLogin(page);const f=await deviceMoveFixture(page,browser),front=f.staff,errors:string[]=[];front.on('pageerror',error=>errors.push(error.message));
 try{
  const p=await f.prepare('1'),lease=await f.claim(p.commandId);await f.report(lease.id,{kind:'ISSUE',outcome:'UNKNOWN',errorCode:'NETWORK_TIMEOUT',cards:[]});await front.getByRole('button',{name:'刷新换房准备',exact:true}).click();
  for(const outcome of ['UNKNOWN','FAILED'] as const){const previousRead=new URL(front.url()).searchParams.get('read');await front.getByRole('button',{name:'读取待核对的目标卡',exact:true}).click();await expect.poll(()=>new URL(front.url()).searchParams.get('read')).not.toBe(previousRead);await expect(front).toHaveURL(/[?&]read=[a-f0-9-]{36}/);const read=new URL(front.url()).searchParams.get('read')!;expect((await f.claim(read)).payload.kind).toBe('READ');const chip='00aBc-SYNTH-MOVE-OBS-'+info.project.name+'-'+outcome;await f.report(read,{kind:'READ',outcome,errorCode:outcome==='FAILED'?'NO_CARD':'VENDOR_PROTOCOL_INVALID',card:null,observations:[partial(lease,chip)]});await front.getByRole('button',{name:'刷新换房准备',exact:true}).click();await assertReadOnly(front,'move-reconciliation',chip);const saved=await f.preparation(p.id);expect(saved).toMatchObject({readyCardCount:0,canCommit:false,canReissue:false});expect(saved.cards).toEqual([]);expect(saved.commands).toHaveLength(1);}
  expect((await f.allCards()).filter(card=>card.stayId===p.targetStayId)).toEqual([]);expect(errors).toEqual([]);
 }finally{await f.close();}
});
