import { randomBytes } from 'node:crypto';
import { expect, request as browserRequest, type Browser, type Page } from '@playwright/test';
import { BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, DeskResponseSchema, CreateDevicePairingResponseSchema, DeviceResponseSchema, DeviceClaimResponseSchema, StaffDeviceCommandResponseSchema, KeyCardsResponseSchema, StaySettingsResponseSchema, ReservationResponseSchema, type DeviceCommandResult, type DeviceCommandLease } from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports';
import {riskOrder,riskPlacement} from './card-risk-fixtures';
const admin='00000000-0000-4000-8000-000000000001',front='00000000-0000-4000-8000-000000000002';
export async function commandFixture(page:Page,browser:Browser,options:{source?:'FRONT_DESK'|'TEAM';shared?:boolean}={}) {
 const original=StaySettingsResponseSchema.parse(await(await page.request.get('/api/stay-settings')).json()).settings;
 const {version:originalVersion,...originalFields}=original;
 const settingsBody={...originalFields,expectedVersion:originalVersion,cardExpiryLocalTime:'12:00',reason:'合成设备命令有效期配置'};
 await reportWrite(page,'/stay-settings',settingsBody,'PUT');
 const suffix=crypto.randomUUID().slice(0,8),building=BuildingResponseSchema.parse(await reportWrite(page,'/buildings',{name:'合成制卡楼'+suffix,keyMode:'MANUAL'})).building;
 const floor=FloorResponseSchema.parse(await reportWrite(page,'/floors',{buildingId:building.id,name:'合成制卡层',sortOrder:1})).floor;
 const type=RoomTypeResponseSchema.parse(await reportWrite(page,'/room-types',{name:'合成制卡型'+suffix,defaultBedCount:3,genderPolicy:'ANY',referencePriceCents:null})).roomType;
 const room=RoomResponseSchema.parse(await reportWrite(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:type.id,kind:'GUEST',number:'合成设备房',bedCount:3,genderPolicyOverride:null,lockCode:'SYNTH-'+suffix,tags:[],position:null})).room;
 await reportWrite(page,'/buildings/'+building.id,{name:building.name,keyMode:'DEVICE',expectedVersion:building.version},'PUT');
 const desk=DeskResponseSchema.parse(await reportWrite(page,'/desks',{name:'合成命令桌位'+suffix,buildingIds:[building.id],staffIds:[admin,front]})).desk;
 const pairing=CreateDevicePairingResponseSchema.parse(await reportWrite(page,'/device-pairings',{deskId:desk.id,expectedDeskVersion:desk.version}));
 expect(pairing.codeAvailable).toBe(true);
 const client=await browserRequest.newContext({baseURL:'http://127.0.0.1:5173'}),secret=randomBytes(32).toString('base64url');
 const pair=await client.post('/api/bridge/pair',{data:{pairingCode:pairing.code,clientSecret:secret,programVersion:'0.0.0-synthetic-e2e'},headers:{'idempotency-key':crypto.randomUUID()}});
 expect(pair.status()).toBe(200);const device=DeviceResponseSchema.parse(await pair.json()).device,authorization='Device '+device.id+'.'+secret;
 const headers=()=>({authorization,'idempotency-key':crypto.randomUUID()});
 async function heartbeat(adapterState:'READY'|'OFFLINE'){const beat=await client.post('/api/bridge/heartbeat',{data:{programVersion:'0.0.0-synthetic-e2e',adapterState,executingCommandId:null},headers:headers()});expect(beat.status()).toBe(200);}
 await heartbeat('READY');
 const order=await riskOrder(page,options.source),placement=await riskPlacement(page,order,room.id);
 const placements=options.source==='TEAM'?[{clientId:crypto.randomUUID(),roomId:room.id,roomVersion:room.version,during:order.during,mode:'ROOM_BLOCK',allocationMode:'EXCLUSIVE',gender:'MALE'}]:placement.placements.map(row=>({...row,allocationMode:options.shared?'SHARED':row.allocationMode}));
 const placed=ReservationResponseSchema.parse(await reportWrite(page,'/reservations/'+order.id+'/allocation/commit',{...placement,placements})).reservation;
 const staff=await browser.newPage();await reportLogin(staff,'合成前台');
 async function claim(expectedId:string):Promise<DeviceCommandLease>{const result=await client.post('/api/bridge/commands/claim',{data:{},headers:headers()});expect(result.status()).toBe(200);const lease=DeviceClaimResponseSchema.parse(await result.json()).command;expect(lease?.id).toBe(expectedId);return lease!;}
 async function report(id:string,result:DeviceCommandResult){const response=await client.post('/api/bridge/commands/'+id+'/result',{data:result,headers:headers()});expect(response.status()).toBe(200);expect(await response.json()).toEqual({accepted:true});}
 async function command(id:string){return StaffDeviceCommandResponseSchema.parse(await(await staff.request.get('/api/device-commands/'+id)).json()).command;}
 async function cards(){return KeyCardsResponseSchema.parse(await(await staff.request.get('/api/key-cards?stayId='+placed.stays[0]!.id)).json()).cards;}
 async function close(){await Promise.all([staff.close(),client.dispose()]);const latest=StaySettingsResponseSchema.parse(await(await page.request.get('/api/stay-settings')).json()).settings;const {version:_old,...saved}=original;void _old;await reportWrite(page,'/stay-settings',{...saved,expectedVersion:latest.version,reason:'合成设备命令恢复有效期配置'},'PUT');}
 return{staff,desk,room,roomLabel:building.name+'/'+room.number,order:placed,claim,report,command,cards,close,heartbeat};
}
export async function createIssueFromUI(f:Awaited<ReturnType<typeof commandFixture>>,amount:string) {
 const page=f.staff;await page.goto('/reservations/'+f.order.id);await page.getByTestId('stay-'+f.order.stays[0]!.id).getByRole('link',{name:'设备制卡与补发',exact:true}).click();
 await page.getByLabel('操作桌位',{exact:true}).selectOption(f.desk.id);await expect(page.getByLabel('制卡数量',{exact:true})).toHaveValue('1');await page.getByLabel('制卡数量',{exact:true}).fill(amount);
 await expect(page.getByRole('button',{name:'提交制卡命令',exact:true})).toBeDisabled();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'提交制卡命令',exact:true}).click();
 await expect(page).toHaveURL(/\/device-commands\/[a-f0-9-]{36}$/);return page.url().split('/').at(-1)!;
}
export function written(lease:DeviceCommandLease,chipSerial:string){if(lease.payload.kind!=='ISSUE')throw new Error('Expected ISSUE');return{chipSerial,validFrom:lease.payload.validFrom,validUntil:lease.payload.validUntil};}
