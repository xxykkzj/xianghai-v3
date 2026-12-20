import {expect,type Browser,type Page} from '@playwright/test';
import {DeviceMovePreparationResponseSchema,KeyCardsResponseSchema,RoomResponseSchema,StayOperationResponseSchema,type DeviceCommandLease} from '@hms/contracts';
import {commandFixture,createIssueFromUI,written} from './command-fixtures';
import {reportWrite} from './helpers/reports';
import {riskLatest} from './card-risk-fixtures';
export async function deviceMoveFixture(page:Page,browser:Browser) {
 const f=await commandFixture(page,browser),front=f.staff;
 const issueId=await createIssueFromUI(f,'1'),lease=await f.claim(issueId);
 await f.report(issueId,{kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[written(lease,'SYNTH-MOVE-SOURCE-'+crypto.randomUUID())]});
 const current=await riskLatest(front,f.order.id);
 StayOperationResponseSchema.parse(await reportWrite(front,'/reservations/'+current.id+'/stays/check-in',{expectedVersion:current.version,selections:[{scope:'ROOM',stayId:current.stays[0]!.id,expectedStayVersion:current.stays[0]!.version}],occurrence:{kind:'NOW'}}));
 const room=f.room,target=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{buildingId:room.buildingId,floorId:room.floorId,roomTypeId:room.roomTypeId,kind:'GUEST',number:'合成换房目标',bedCount:3,genderPolicyOverride:null,lockCode:'SYNTH-MOVE-'+crypto.randomUUID(),tags:[],position:null})).room;
 async function preparation(id:string){return DeviceMovePreparationResponseSchema.parse(await(await front.request.get('/api/device-move-preparations/'+id)).json()).preparation;}
 async function allCards(){return KeyCardsResponseSchema.parse(await(await front.request.get('/api/key-cards?reservationId='+f.order.id)).json()).cards;}
 async function fillPrepare(amount:string){
  await front.goto('/reservations/'+f.order.id);await front.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('button',{name:'换房',exact:true}).click();await front.getByLabel('目标房间',{exact:true}).selectOption(target.id);await front.getByRole('link',{name:'进入设备换房准备',exact:true}).click();
  await expect(front.getByRole('heading',{name:'准备新房卡',exact:true})).toBeVisible();await front.getByLabel('目标房间',{exact:true}).selectOption(target.id);await front.getByLabel('办理原因',{exact:true}).fill('合成设备换房完整流程');await front.getByLabel('换房制卡桌位',{exact:true}).selectOption(f.desk.id);
  await expect(front.getByLabel('目标房制卡数量',{exact:true})).toHaveValue('1');await front.getByLabel('目标房制卡数量',{exact:true}).fill(amount);await front.getByRole('checkbox',{name:'已核对原住宿、目标房、办理范围、桌位和本次数量，确认仅准备目标房卡',exact:true}).check();
 }
 async function prepare(amount:string){await fillPrepare(amount);await front.getByRole('button',{name:'提交目标房制卡准备',exact:true}).click();await expect(front).toHaveURL(/\/device-move-preparations\/[a-f0-9-]{36}$/);return preparation(front.url().split('/').at(-1)!);}
 async function readPhysical(issue:DeviceCommandLease,chip:string){await front.getByRole('button',{name:'读取待核对的目标卡',exact:true}).click();await expect(front).toHaveURL(/[?&]read=[a-f0-9-]{36}/);const id=new URL(front.url()).searchParams.get('read')!;expect((await f.claim(id)).payload.kind).toBe('READ');if(issue.payload.kind!=='ISSUE')throw new Error('Expected issue');await f.report(id,{kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...written(issue,chip),lockCode:issue.payload.lockCode}});await front.getByRole('button',{name:'刷新换房准备',exact:true}).click();return id;}
 async function confirmMove(){const panel=front.getByTestId('device-move-final');await panel.getByRole('checkbox',{name:'已确认目标卡备好、办理范围和目标房无误，现在完成本次换房',exact:true}).check();await panel.getByRole('button',{name:'确认目标卡并完成换房',exact:true}).click();}
 return {...f,target,preparation,allCards,fillPrepare,prepare,readPhysical,confirmMove};
}
