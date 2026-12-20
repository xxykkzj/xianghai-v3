import {expect,test} from '@playwright/test';
import {reportLogin} from './helpers/reports';
import {deviceMoveFixture} from './device-move-fixtures';
import {written} from './command-fixtures';
test('KEY-08：已确认追加卡时周期读取不能吞掉真实鼠标点击',async({page,browser})=>{
 await reportLogin(page);const f=await deviceMoveFixture(page,browser),front=f.staff;let release=()=>{};
 try{
  await front.clock.install();const p=await f.prepare('2'),lease=await f.claim(p.commandId);await f.report(lease.id,{kind:'ISSUE',outcome:'FAILED',errorCode:'NO_CARD',cards:[written(lease,'SYNTH-POINTER-'+crypto.randomUUID())]});await front.getByRole('button',{name:'刷新换房准备',exact:true}).click();await expect(front.getByTestId('move-ready-counts')).toContainText('目标卡 1 张');
  const check=front.getByRole('checkbox',{name:'已核对已制卡与实物需要，确认只追加上述数量',exact:true});await check.check();const send=front.getByRole('button',{name:'提交额外目标卡准备',exact:true});await expect(send).toBeEnabled();
  let resumedReads=0;front.on('request',r=>{if(r.method()==='GET'&&r.url().endsWith('/api/device-move-preparations/'+p.id))resumedReads++;});await check.uncheck();await front.clock.runFor(2100);await expect.poll(()=>resumedReads).toBeGreaterThan(0);await expect(check).toBeEnabled();await check.check();
  let gated=0,posts=0;const gate=new Promise<void>(done=>{release=done;});
  front.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/device-move-preparations/'+p.id+'/commands'))posts++;});
  await front.route('**/api/device-move-preparations/'+p.id,async route=>{const response=await route.fetch();expect(response.status()).toBe(200);gated++;await gate;await route.fulfill({response});});
  await send.scrollIntoViewIfNeeded();const box=await send.boundingBox();expect(box).not.toBeNull();await front.mouse.move(box!.x+box!.width/2,box!.y+box!.height/2);await front.mouse.down();await front.clock.runFor(2100);
  await front.waitForTimeout(100);const state=await send.evaluate(button=>({buttonDisabled:(button as HTMLButtonElement).disabled,fieldsetDisabled:button.closest('fieldset')?.disabled??false}));await front.mouse.up();release();
  await test.info().attach('safe-click-observation',{body:JSON.stringify({gated,...state,posts}),contentType:'application/json'});await expect.poll(()=>posts,{message:JSON.stringify({gated,...state})}).toBe(1);expect(state.fieldsetDisabled).toBe(false);await expect.poll(async()=>(await f.preparation(p.id)).commands.length).toBe(2);await expect(check).not.toBeChecked();await expect.poll(()=>gated).toBeGreaterThan(0);
 }finally{release();await f.close();}
});
