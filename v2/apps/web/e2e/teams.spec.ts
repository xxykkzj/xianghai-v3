import { expectSignedIn, logout } from './helpers/session.js';
import { syntheticPrintedCardNumber } from './card-fixtures';
import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, name = '合成管理员') {
  await page.goto('/login');
  await page.getByLabel('合成身份').selectOption({ label: name });
  await page.getByRole('button', { name: '使用合成身份进入' }).click();
  await expectSignedIn(page);
}

test('TEAM-01 TEAM-02：团队建单明确选择模式，四列 Excel 为名单主入口', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await login(page); await page.goto('/reservations');
  await page.getByRole('button', { name: '新建团队', exact: true }).click();
  await expect(page.getByLabel('团队名称', { exact: true })).toBeVisible();
  await expect(page.getByLabel('团队类别', { exact: true })).toBeVisible();
  await page.getByLabel('团队管理方式', { exact: true }).selectOption('ROOM_BLOCK');
  await expect(page.getByTestId('team-mode-explanation')).toContainText('不记录谁住哪间');
  await expect(page.getByRole('link', { name: '下载四列名单模板', exact: true })).toBeVisible();
  await expect(page.getByLabel('团队 Excel 文件', { exact: true })).toBeVisible();
  await page.getByLabel('团队管理方式', { exact: true }).selectOption('PERSON');
  await expect(page.getByTestId('team-mode-explanation')).toContainText('按人安排');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

import { BuildingResponseSchema, FloorResponseSchema, RoomTypeResponseSchema, RoomResponseSchema, TeamCategoryResponseSchema, ReservationResponseSchema, DraftResponseSchema, SessionResponseSchema, StayOperationResponseSchema, KeyCardsResponseSchema, type Reservation } from '@hms/contracts';
import { createSyntheticTeamRosterWorkbook } from '../../../packages/domain/test/helpers/team-roster-workbook.js';
function date(offset=0){const value=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const d=new Date(`${value}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);}
async function write(page:Page,path:string,data:object,method:'POST'|'PUT'='POST'){const session=SessionResponseSchema.parse(await(await page.request.get('/api/session')).json());const response=await page.request.fetch(`/api${path}`,{method,data,headers:{origin:'http://127.0.0.1:5173','x-csrf-token':session.csrfToken,'idempotency-key':crypto.randomUUID()}});const body:unknown=await response.json();const code=body&&typeof body==='object'&&'code'in body?String(body.code):'NO_ERROR_CODE';expect(response.ok(),`${method} ${path}: ${response.status()} ${code}`).toBe(true);return body;}
async function category(page:Page){return TeamCategoryResponseSchema.parse(await write(page,'/team-categories',{name:`合成类别${crypto.randomUUID().slice(0,8)}`})).category;}
async function inventory(page:Page,count=8,keyMode:'NONE'|'MANUAL'='NONE'){const suffix=crypto.randomUUID().slice(0,8);const building=BuildingResponseSchema.parse(await write(page,'/buildings',{name:`合成团队楼${suffix}`,keyMode})).building;const floor=FloorResponseSchema.parse(await write(page,'/floors',{buildingId:building.id,name:'合成团队层',sortOrder:1})).floor;const roomType=RoomTypeResponseSchema.parse(await write(page,'/room-types',{name:`合成团队型${suffix}`,defaultBedCount:4,genderPolicy:'ANY',referencePriceCents:null})).roomType;const rooms=[];for(let i=1;i<=count;i++)rooms.push(RoomResponseSchema.parse(await write(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:roomType.id,kind:'GUEST',number:`合成团房${i}`,bedCount:4,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room);return{rooms,roomType};}
function roster(count:number){return Array.from({length:count},(_,index)=>[`合成团员${index+1}`,index%2?'女':'男','','']);}
async function newDraft(page:Page,mode:'PERSON'|'ROOM_BLOCK'='ROOM_BLOCK'){const c=await category(page);await page.goto('/reservations');await page.getByRole('button',{name:'新建团队',exact:true}).click();await page.getByLabel('团队名称',{exact:true}).fill(`合成演练团${crypto.randomUUID().slice(0,8)}`);await page.getByLabel('团队类别',{exact:true}).selectOption(c.id);await page.getByLabel('团队管理方式',{exact:true}).selectOption(mode);await page.getByLabel('计划离开',{exact:true}).fill(date(3));await page.getByRole('button',{name:'保存草稿',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'草稿已保存'})).toBeVisible();return page.url().match(/drafts\/([a-f0-9-]+)/)![1]!;}
async function previewFile(page:Page,rows:readonly(readonly unknown[])[]){const bytes=await createSyntheticTeamRosterWorkbook(rows);await page.getByLabel('团队 Excel 文件',{exact:true}).setInputFiles({name:'合成团队名单.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(bytes)});await page.getByRole('button',{name:'预检团队名单',exact:true}).click();await expect(page.getByTestId('team-import-summary')).toBeVisible();return bytes;}
async function addRoster(page:Page,count:number){await previewFile(page,roster(count));await expect(page.getByLabel('团队名称',{exact:true})).toBeDisabled();await page.getByRole('button',{name:'确认追加名单',exact:true}).click();await expect(page.getByTestId('draft-member-count')).toHaveText(`名单 ${count} 人`);await expect(page.getByLabel('团队名称',{exact:true})).toBeEnabled();}
async function createTeam(page:Page,count=24,mode:'PERSON'|'ROOM_BLOCK'='ROOM_BLOCK'){await newDraft(page,mode);await addRoster(page,count);await page.getByRole('button',{name:mode==='ROOM_BLOCK'?'建立团队用房订单':'建立待分房订单',exact:true}).click();await expect(page.getByRole('heading',{name:'预订详情',exact:true})).toBeVisible();return latest(page,page.url().split('/').at(-1)!);}
async function latest(page:Page,id:string){return ReservationResponseSchema.parse(await(await page.request.get(`/api/reservations/${id}`)).json()).reservation;}
async function addRooms(page:Page,rooms:ReturnType<typeof RoomResponseSchema.parse>['room'][]){await page.getByRole('button',{name:'给本团加房',exact:true}).click();for(const[index,room]of rooms.entries()){await page.getByRole('button',{name:'手动添加团队房间',exact:true}).click();await page.getByLabel(`团队第 ${index+1} 间房间`,{exact:true}).selectOption(room.id);await page.getByLabel(`团队第 ${index+1} 间性别`,{exact:true}).selectOption(index%2?'FEMALE':'MALE');}await page.getByRole('button',{name:'核查新增房间',exact:true}).click();await expect(page.getByTestId('team-room-preview')).toContainText('新增房间可以确认');await page.getByRole('button',{name:`确认新增 ${rooms.length} 间房`,exact:true}).click();await expect(page.getByRole('status').filter({hasText:`已增加 ${rooms.length} 间房`})).toBeVisible();}
function facts(reservation:Reservation){return reservation.stays.map(stay=>({id:stay.id,version:stay.version,roomId:stay.roomId,during:stay.during,status:stay.status,heldBedIds:stay.heldBedIds,memberIds:stay.memberIds,outstandingCardIds:stay.cardSafety?.outstandingCardIds}));}

test('TEAM-03 TEAM-04 TEAM-05 TEAM-06：24 人六房加二房，未用撤与用过退分开，单房续住不动其余',async({page})=>{
  test.setTimeout(120_000);await page.setViewportSize({width:360,height:780});await login(page);const {rooms}=await inventory(page);let reservation=await createTeam(page);await addRooms(page,rooms.slice(0,6));reservation=await latest(page,reservation.id);
  expect(reservation.members).toHaveLength(24);expect(reservation.stays).toHaveLength(6);expect(reservation.stays.every(stay=>stay.memberIds.length===0&&(stay.occupants?.length??0)===0)).toBe(true);await expect(page.getByTestId('reservation-summary')).toContainText('实际在住人数未登记');
  const original=facts(reservation);await addRooms(page,rooms.slice(6));let after=await latest(page,reservation.id);expect(facts(after).filter(stay=>original.some(old=>old.id===stay.id))).toEqual(original);expect(after.members).toHaveLength(24);
  const unused=after.stays.find(stay=>stay.roomId===rooms[6]!.id)!;await page.getByTestId(`stay-${unused.id}`).getByRole('button',{name:'未用撤回',exact:true}).click();await page.getByLabel('团队减房原因').fill('合成演练未交付房间');const unusedResponse=page.waitForResponse(response=>response.url().endsWith(`/team-rooms/${unused.id}/remove`)&&response.request().method()==='POST');await page.getByRole('button',{name:'确认未用撤回',exact:true}).click();expect(StayOperationResponseSchema.parse(await(await unusedResponse).json()).cleaningTasks).toHaveLength(0);await expect(page.getByTestId(`stay-${unused.id}`)).toContainText('未使用');
  const used=after.stays.find(stay=>stay.roomId===rooms[7]!.id)!;await page.getByTestId(`stay-${used.id}`).getByRole('button',{name:'办理入住',exact:true}).click();await page.getByRole('button',{name:'确认办理入住',exact:true}).click();await expect(page.getByTestId(`stay-${used.id}`).locator('.room-state')).toHaveText('已入住');await page.getByTestId(`stay-${used.id}`).getByRole('button',{name:'用过退房',exact:true}).click();await page.getByLabel('团队减房原因').fill('合成演练实际用过');const usedResponse=page.waitForResponse(response=>response.url().endsWith(`/team-rooms/${used.id}/remove`)&&response.request().method()==='POST');await page.getByRole('button',{name:'确认用过退房',exact:true}).click();expect(StayOperationResponseSchema.parse(await(await usedResponse).json()).cleaningTasks).toHaveLength(1);await expect(page.getByTestId(`stay-${used.id}`)).toContainText('已退房');
  const chosen=reservation.stays[0]!;await page.getByTestId(`stay-${chosen.id}`).getByRole('button',{name:'续住',exact:true}).click();await page.getByLabel('新的离开日期').fill(date(4));await page.getByLabel('办理原因',{exact:true}).fill('合成单房续住');await page.getByRole('button',{name:'核查续住',exact:true}).click();await expect(page.getByTestId('stay-preview')).toContainText('可以确认');await page.getByRole('button',{name:'确认续住',exact:true}).click();await expect(page.getByTestId(`stay-${chosen.id}`)).toContainText(date(4));after=await latest(page,reservation.id);expect(facts(after).filter(stay=>original.some(old=>old.id===stay.id)&&stay.id!==chosen.id)).toEqual(original.filter(stay=>stay.id!==chosen.id));expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('TEAM-02 TEAM-08 RES-07：500 行 Excel 分页预检，确认响应丢失后原 UUID 核对且不重复追加',async({page})=>{
  test.setTimeout(60_000);await login(page);const draftId=await newDraft(page);const rows=roster(500);await previewFile(page,rows);await expect(page.getByTestId('team-import-summary')).toContainText('共 500 行');await expect(page.getByLabel('第 1 位姓名')).toHaveCount(0);await expect(page.getByLabel('团队名称',{exact:true})).toBeDisabled();await page.getByRole('button',{name:'下一页预检',exact:true}).click();await expect(page.getByRole('cell',{name:'合成团员26',exact:true})).toBeVisible();
  await page.route('**/api/team-roster-imports/*/commit',async route=>{await route.fetch();await route.abort('connectionfailed');},{times:1});await page.getByRole('button',{name:'确认追加名单',exact:true}).click();await expect(page.getByRole('alert')).toContainText('结果待核对');const storage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));expect(storage).not.toContain('合成团员');expect(storage).not.toContain('contentBase64');await page.reload();await page.getByRole('button',{name:'用原请求核对',exact:true}).click();await expect(page.getByTestId('draft-member-count')).toHaveText('名单 500 人');await expect(page.getByRole('button',{name:'添加一位访客',exact:true})).toBeDisabled();const draft=DraftResponseSchema.parse(await(await page.request.get(`/api/reservation-drafts/${draftId}`)).json()).draft;expect(draft.payload.members).toHaveLength(500);expect(new Set(draft.payload.members.map(member=>member.id)).size).toBe(500);for(let i=1;i<20;i++)await page.getByRole('button',{name:'下一页名单',exact:true}).click();await expect(page.getByLabel('第 500 位姓名')).toHaveValue('合成团员500');
});

test('TEAM-02 IDC-05：Excel 错误按原行定位，修正后同名同电话保持两人',async({page})=>{
  await login(page);await newDraft(page);await previewFile(page,[['合成同名','未知','',''],['合成同名','男','','10000000']]);await expect(page.locator('.import-errors')).toContainText('第 2 行');await expect(page.getByRole('button',{name:'确认追加名单',exact:true})).toBeDisabled();await page.getByRole('button',{name:'结束本次预检',exact:true}).click();await previewFile(page,[['合成同名','女','','10000000'],['合成同名','男','','10000000']]);await page.getByRole('button',{name:'确认追加名单',exact:true}).click();await expect(page.getByTestId('draft-member-count')).toHaveText('名单 2 人');await expect(page.getByLabel('第 1 位姓名')).toHaveValue('合成同名');await expect(page.getByLabel('第 2 位姓名')).toHaveValue('合成同名');
});

test('TEAM-05 KEY-09：团队未用撤回先处理原卡，线下收回登记后才能释放',async({page})=>{
  test.setTimeout(60_000);await login(page);const {rooms}=await inventory(page,1,'MANUAL');const reservation=await createTeam(page,2);await addRooms(page,rooms);let current=await latest(page,reservation.id);const stay=current.stays[0]!;await write(page,`/reservations/${current.id}/stays/${stay.id}/manual-cards`,{expectedVersion:current.version,expectedStayVersion:stay.version,cards:[{printedCardNumber:syntheticPrintedCardNumber(test.info(),201),validFrom:`${date()}T00:00:00+08:00`,validUntil:`${date(3)}T23:59:00+08:00`,issueKind:'NEW',confirmedPrepared:true,replacesCardId:null}],occurrence:{kind:'NOW'}});await page.reload();await page.getByTestId(`stay-${stay.id}`).getByRole('button',{name:'未用撤回',exact:true}).click();await page.getByLabel('团队减房原因').fill('合成未交付');await expect(page.getByRole('alert')).toContainText('团队减房必须先');await expect(page.getByRole('button',{name:'确认未用撤回',exact:true})).toBeDisabled();await page.locator('.team-remove-form').getByRole('link',{name:'处理本段房卡',exact:true}).click();await page.getByRole('button',{name:'登记已收卡',exact:true}).click();await page.getByLabel('已实际收回并完成线下房卡处理').check();await page.getByRole('button',{name:'确认房卡登记',exact:true}).click();await expect(page.getByTestId('key-card-list')).toContainText('已收回');await page.goto(`/reservations/${reservation.id}`);await page.getByTestId(`stay-${stay.id}`).getByRole('button',{name:'未用撤回',exact:true}).click();await page.getByLabel('团队减房原因').fill('合成已收卡后撤回');await page.getByRole('button',{name:'确认未用撤回',exact:true}).click();await expect(page.getByTestId(`stay-${stay.id}`)).toContainText('未使用');current=await latest(page,reservation.id);expect(current.members).toHaveLength(2);const cards=KeyCardsResponseSchema.parse(await(await page.request.get(`/api/key-cards?reservationId=${reservation.id}`)).json()).cards;expect(cards[0]?.state).toBe('RETURNED');
});

test('TEAM-07 IAM-02：管理员维护类别，前台与保洁不能进入类别维护',async({page})=>{
  await login(page);await page.goto('/team-categories');const name=`合成类别界面${crypto.randomUUID().slice(0,8)}`;await page.getByLabel('新团队类别名称').fill(name);await page.getByRole('button',{name:'新增团队类别',exact:true}).click();await expect(page.getByRole('status')).toContainText('团队类别已保存');await page.getByLabel('团队类别名称',{exact:true}).fill(`${name}改`);await page.getByRole('button',{name:'保存团队类别',exact:true}).click();await expect(page.getByLabel('管理团队类别').locator('option').filter({hasText:`${name}改`})).toHaveCount(1);await page.getByRole('button',{name:'归档团队类别',exact:true}).click();await expect(page.getByLabel('管理团队类别').locator('option').filter({hasText:`${name}改（已归档）`})).toHaveCount(1);await logout(page);await login(page,'合成前台');await page.goto('/team-categories');await expect(page.getByRole('heading',{name:'当前岗位无权查看此页面'})).toBeVisible();await logout(page);await login(page,'合成保洁');await page.goto('/reservations');await expect(page.getByRole('heading',{name:'当前岗位无权查看此页面'})).toBeVisible();expect((await page.request.get('/api/team-roster-imports/template')).status()).toBe(403);
});

async function apiTeam(page:Page,mode:'PERSON'|'ROOM_BLOCK',count=4){const c=await category(page);const draftId=crypto.randomUUID();const members=roster(count).map((row,index)=>({id:crypto.randomUUID(),personId:null,name:row[0],gender:index%2?'FEMALE':'MALE',phone:null,document:{action:'CLEAR'}}));const draft=DraftResponseSchema.parse(await write(page,`/reservation-drafts/${draftId}`,{expectedVersion:0,payload:{source:'TEAM',mode,team:{name:'合成既有团队',categoryId:c.id},during:{from:date(),to:date(3)},contact:null,referrer:null,remarks:'',members}},'PUT')).draft;const reservation=ReservationResponseSchema.parse(await write(page,'/reservations',{draftId,draftVersion:draft.version})).reservation;await page.goto(`/reservations/${reservation.id}`);await expect(page.getByRole('heading',{name:'预订详情',exact:true})).toBeVisible();return reservation;}

test('TEAM-01 TEAM-08：按人团队只为勾选本批成员分别建议男女房间',async({page})=>{
  test.setTimeout(60_000);await login(page);const {roomType}=await inventory(page,4);const reservation=await apiTeam(page,'PERSON');await page.getByRole('button',{name:'安排房间',exact:true}).click();await page.getByLabel('优先房型',{exact:true}).selectOption(roomType.id);await page.getByRole('button',{name:'清空选择',exact:true}).click();await page.getByLabel('合成团员1 · 男众',{exact:true}).check();await page.getByLabel('合成团员2 · 女众',{exact:true}).check();await page.getByRole('button',{name:'全部住一间',exact:true}).click();await expect(page.getByTestId('allocation-row')).toHaveCount(2);expect((await latest(page,reservation.id)).stays).toHaveLength(0);await page.getByRole('button',{name:'核查分房方案',exact:true}).click();await expect(page.getByTestId('allocation-preview')).toContainText('可以确认');await page.getByRole('button',{name:'确认分房',exact:true}).click();await expect(page.getByTestId('reservation-summary')).toContainText('待分房 2 人');const after=await latest(page,reservation.id);expect(after.stays).toHaveLength(2);expect(new Set(after.stays.map(stay=>stay.gender)).size).toBe(2);expect(after.members).toHaveLength(4);
});

test('TEAM-03 TEAM-06 RES-07：在住团队编辑名单不改变原房，模式日期锁定',async({page})=>{
  test.setTimeout(60_000);await login(page);const {rooms}=await inventory(page,1);const reservation=await apiTeam(page,'ROOM_BLOCK');await addRooms(page,rooms);let before=await latest(page,reservation.id);const stay=before.stays[0]!;await write(page,`/reservations/${reservation.id}/stays/check-in`,{expectedVersion:before.version,selections:[{scope:'ROOM',stayId:stay.id,expectedStayVersion:stay.version}],occurrence:{kind:'NOW'}});await page.reload();before=await latest(page,reservation.id);await page.getByRole('button',{name:'修改团队名单',exact:true}).click();await expect(page.getByLabel('团队管理方式',{exact:true})).toBeDisabled();await expect(page.getByLabel('计划到达',{exact:true})).toBeDisabled();await page.getByRole('button',{name:'添加一位访客',exact:true}).click();await page.getByLabel('第 5 位姓名',{exact:true}).fill('合成追加团员');await page.getByLabel('第 5 位性别',{exact:true}).selectOption('MALE');await page.getByRole('button',{name:'保存草稿',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'草稿已保存'})).toBeVisible();await page.getByRole('button',{name:'保存订单修改',exact:true}).click();await expect(page.getByTestId('reservation-summary')).toContainText('名单 5 人');const after=await latest(page,reservation.id);expect(facts(after)).toEqual(facts(before));expect(after.members).toHaveLength(5);expect(after.mode).toBe('ROOM_BLOCK');expect(after.during).toEqual(before.during);await expect(page.getByTestId('reservation-members')).toContainText('完整名单，不记录个人房间');
});

test('TEAM-08：团队按房建议只按声明性别和房数，预检不创建个人住宿',async({page})=>{
  test.setTimeout(60_000);await login(page);const {roomType}=await inventory(page,3);const reservation=await apiTeam(page,'ROOM_BLOCK');await page.getByRole('button',{name:'给本团加房',exact:true}).click();await page.getByLabel('团队优先房型',{exact:true}).selectOption(roomType.id);await page.getByLabel('男众房间数',{exact:true}).fill('1');await page.getByLabel('女众房间数',{exact:true}).fill('1');await page.getByRole('button',{name:'按本批性别建议房间',exact:true}).click();await expect(page.getByTestId('team-room-row')).toHaveCount(2);expect((await latest(page,reservation.id)).stays).toHaveLength(0);await page.getByRole('button',{name:'核查新增房间',exact:true}).click();await expect(page.getByTestId('team-room-preview')).toContainText('可以确认');await page.getByRole('button',{name:'确认新增 2 间房',exact:true}).click();await expect(page.getByTestId('reservation-summary')).toContainText('有效用房 2 间');const after=await latest(page,reservation.id);expect(after.stays.every(stay=>stay.memberIds.length===0&&(stay.occupants?.length??0)===0)).toBe(true);expect(new Set(after.stays.map(stay=>stay.gender)).size).toBe(2);
});

function syntheticIdentity(index:number){const body=`99010120000101${String(index).padStart(3,'0')}`;const weights=[7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2];return body+'10X98765432'[weights.reduce((sum,weight,i)=>sum+weight*Number(body[i]),0)%11]!;}

test('TEAM-02 IDC-02 IDC-04：重复证件标关联行，同文件重复提示升草稿版本再预检，原文不入存储',async({page})=>{
  test.setTimeout(60_000);await login(page);await newDraft(page);const raw=syntheticIdentity(101);const bytes=await previewFile(page,[['合成证件甲','男',raw,''],['合成证件乙','男',raw,'']]);await expect(page.locator('.import-errors')).toContainText('关联第');await expect(page.getByRole('button',{name:'确认追加名单',exact:true})).toBeDisabled();expect(await page.locator('main').innerText()).not.toContain(raw);await page.getByRole('button',{name:'结束本次预检',exact:true}).click();await page.getByLabel('团队 Excel 文件',{exact:true}).setInputFiles({name:'合成重复文件.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(bytes)});await page.getByRole('button',{name:'预检团队名单',exact:true}).click();await expect(page.getByRole('alert')).toContainText('已');await expect(page.locator('.team-import')).toContainText('取得新版本后重新选择文件预检');await page.getByRole('button',{name:'结束本次预检',exact:true}).click();await page.getByRole('button',{name:'保存草稿',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'草稿已保存'})).toBeVisible();await previewFile(page,[['合成证件甲','男',raw,''],['合成证件乙','女',syntheticIdentity(102),'']]);await page.getByRole('button',{name:'确认追加名单',exact:true}).click();await expect(page.getByTestId('draft-member-count')).toHaveText('名单 2 人');await expect(page.getByTestId('member-1')).toContainText('已保护');const storage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));expect(storage).not.toContain(raw);expect(storage).not.toContain('合成证件');
});

test('TEAM-02 STAY-09：预检丢响应刷新按 UUID 恢复，迟到旧预检不能覆盖已追加草稿', async ({ page }) => {
  test.setTimeout(60_000);
  const { IdSchema, OperationReceiptSchema, TeamRosterImportPreviewResponseSchema } = await import('@hms/contracts');
  await login(page);
  const draftId = await newDraft(page);
  const originalDraft = DraftResponseSchema.parse(await (await page.request.get(`/api/reservation-drafts/${draftId}`)).json()).draft;
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  const pointerKey = `hms:team-import:${session.staff.id}:${draftId}`;
  const operationKey = `hms:reservation-operation:${session.staff.id}:team-import-preview:${draftId}`;
  const raw = syntheticIdentity(103);
  const bytes = await createSyntheticTeamRosterWorkbook([['合成恢复甲', '男', raw, ''], ['合成恢复乙', '女', '', '']]);
  await page.getByLabel('团队 Excel 文件', { exact: true }).setInputFiles({
    name: '合成恢复.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(bytes),
  });

  const uploadPattern = '**/api/team-roster-imports/*';
  const upload = { started: false, finished: false, error: null as string | null, batchId: '' };
  const uploadRoute = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'PUT' || upload.started) {
      try { await route.continue(); } catch { upload.error = 'UNRELATED_UPLOAD_ROUTE_CONTINUE_FAILED'; }
      return;
    }
    upload.started = true;
    try {
      const response = await route.fetch({ timeout: 10_000, maxRetries: 0 });
      const parsed = TeamRosterImportPreviewResponseSchema.safeParse(await response.json());
      if (!response.ok() || !parsed.success || parsed.data.state !== 'PREVIEW'
        || parsed.data.draftId !== draftId || parsed.data.draftVersion !== originalDraft.version) {
        upload.error = 'UPLOAD_PERSISTED_PREVIEW_INVALID';
      } else {
        upload.batchId = parsed.data.batchId;
      }
      await route.abort('connectionfailed');
    } catch {
      upload.error ??= 'UPLOAD_FETCH_OR_ABORT_FAILED';
      try { await route.abort('failed'); } catch { upload.error = 'UPLOAD_ABORT_CLEANUP_FAILED'; }
    } finally {
      upload.finished = true;
    }
  };
  let release = () => {};
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const late = {
    arrived: false, captured: false, finished: false, error: null as string | null,
    fulfilled: false, fulfillRejected: false, browserFinished: false, browserAborted: false,
    abortedAfterCommitResponse: false,
  };
  let batchUrl = '';
  let oldRequest: import('@playwright/test').Request | undefined;
  let commitAcknowledged = false;
  const onResponse = (response: import('@playwright/test').Response) => {
    if (response.url() === `${batchUrl}/commit` && response.request().method() === 'POST' && response.status() === 200) commitAcknowledged = true;
  };
  const onFailed = (request: import('@playwright/test').Request) => {
    if (request !== oldRequest) return;
    late.browserAborted = request.failure()?.errorText === 'net::ERR_ABORTED';
    late.abortedAfterCommitResponse = commitAcknowledged;
  };
  const onFinished = (request: import('@playwright/test').Request) => {
    if (request === oldRequest) late.browserFinished = true;
  };
  const delayedRoute = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'GET' || late.arrived) {
      try { await route.continue(); } catch { late.error = 'UNRELATED_GET_ROUTE_CONTINUE_FAILED'; }
      return;
    }
    oldRequest = route.request();
    late.arrived = true;
    try {
      const response = await route.fetch({ timeout: 10_000, maxRetries: 0 });
      const parsed = TeamRosterImportPreviewResponseSchema.safeParse(await response.json());
      if (!response.ok() || !parsed.success || parsed.data.batchId !== upload.batchId
        || parsed.data.state !== 'PREVIEW' || parsed.data.draftId !== draftId
        || parsed.data.draftVersion !== originalDraft.version || parsed.data.counts.totalRows !== 2) {
        late.error = 'OLD_GET_PREVIEW_INVALID';
        await route.abort('failed');
        return;
      }
      late.captured = true;
      await blocked;
      try { await route.fulfill({ response }); late.fulfilled = true; }
      catch { late.fulfillRejected = true; }
    } catch {
      late.error ??= 'OLD_GET_FETCH_OR_CAPTURE_FAILED';
      try { await route.abort('failed'); } catch { late.error = 'OLD_GET_ABORT_CLEANUP_FAILED'; }
    } finally {
      late.finished = true;
    }
  };

  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  page.on('requestfinished', onFinished);
  try {
    await page.route(uploadPattern, uploadRoute);
    await test.step('预检已持久化后丢响应，浏览器仅保留安全 UUID', async () => {
      await page.getByRole('button', { name: '预检团队名单', exact: true }).click();
      await expect.poll(() => upload.error ?? (upload.finished ? 'finished' : 'waiting')).toBe('finished');
      await expect(page.getByRole('alert')).toContainText('结果待核对');
      const pointers = await page.evaluate(({ pointerKey, operationKey }) => ({
        batch: localStorage.getItem(pointerKey), operation: sessionStorage.getItem(operationKey),
      }), { pointerKey, operationKey });
      expect(IdSchema.safeParse(pointers.batch).success, 'SAFE_BATCH_UUID').toBe(true);
      expect(IdSchema.safeParse(pointers.operation).success, 'SAFE_OPERATION_UUID').toBe(true);
      expect(pointers.batch).toBe(upload.batchId);
      batchUrl = new URL(`/api/team-roster-imports/${upload.batchId}`, page.url()).href;
      const receiptResponse = await page.request.get(`/api/reservation-operations/${pointers.operation}`);
      const receipt = OperationReceiptSchema.parse(await receiptResponse.json());
      expect(receipt.state, 'ORIGINAL_PREVIEW_RECEIPT_PERSISTED').toBe('COMPLETED');
      if (receipt.state !== 'COMPLETED') throw new Error('ORIGINAL_PREVIEW_RECEIPT_MISSING');
      expect(receipt.status).toBe(200);
      const preview = TeamRosterImportPreviewResponseSchema.safeParse(receipt.body);
      expect(preview.success, 'ORIGINAL_PREVIEW_RECEIPT_SCHEMA').toBe(true);
      if (!preview.success) throw new Error('ORIGINAL_PREVIEW_RECEIPT_INVALID');
      expect({ batch: preview.data.batchId, state: preview.data.state, version: preview.data.draftVersion })
        .toEqual({ batch: upload.batchId, state: 'PREVIEW', version: originalDraft.version });
    }, { timeout: 10_000 });
    await page.unroute(uploadPattern, uploadRoute);
    await page.route(batchUrl, delayedRoute);
    await test.step('刷新后旧 GET 到达并捕获真实 PREVIEW，尚未释放响应', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => late.error ?? (late.arrived ? 'arrived' : 'waiting'), { message: 'OLD_GET_ARRIVAL' }).toBe('arrived');
      await expect.poll(() => late.error ?? (late.captured ? 'captured' : 'waiting'), { message: 'OLD_GET_CAPTURE' }).toBe('captured');
      expect(late.finished, 'OLD_GET_STILL_HELD').toBe(false);
    }, { timeout: 10_000 });
    await test.step('用原回执恢复预检，确认追加两人', async () => {
      await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
      await expect(page.getByTestId('team-import-summary')).toContainText('共 2 行');
      expect(late.captured).toBe(true);
      expect(late.finished, 'OLD_GET_HELD_UNTIL_COMMIT').toBe(false);
      await page.getByRole('button', { name: '确认追加名单', exact: true }).click();
      await expect(page.getByTestId('draft-member-count')).toHaveText('名单 2 人');
    }, { timeout: 10_000 });
    await test.step('旧 GET 已交付或被提交取消，不能覆盖新草稿', async () => {
      release();
      await expect.poll(() => late.error ?? (late.finished ? 'finished' : 'waiting'), { message: 'OLD_GET_HANDLER_FINISHED' }).toBe('finished');
      await expect.poll(() => late.browserAborted || late.browserFinished, { message: 'OLD_GET_BROWSER_TERMINAL_EVENT' }).toBe(true);
      if (late.browserAborted) {
        expect(late.abortedAfterCommitResponse, 'OLD_GET_ABORT_AFTER_SUCCESSFUL_COMMIT_RESPONSE').toBe(true);
      } else {
        expect(late.fulfilled, 'OLD_GET_RESPONSE_DELIVERED').toBe(true);
        expect(late.fulfillRejected, 'OLD_GET_FULFILL_NOT_REJECTED').toBe(false);
      }
      const draft = DraftResponseSchema.parse(await (await page.request.get(`/api/reservation-drafts/${draftId}`)).json()).draft;
      expect(draft.payload.members).toHaveLength(2);
      expect(draft.version).toBe(originalDraft.version + 1);
      await expect(page.getByTestId('team-import-summary')).toHaveCount(0);
      await expect(page.getByTestId('draft-member-count')).toHaveText('名单 2 人');
      await expect(page.getByLabel('团队名称', { exact: true })).toBeEnabled();
      test.info().annotations.push({ type: 'team-recovery-old-get', description: late.browserAborted ? 'aborted-after-successful-commit-response' : 'delivered-after-successful-commit' });
      expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain(raw);
      expect(await page.evaluate(key => localStorage.getItem(key), pointerKey)).toBeNull();
    }, { timeout: 10_000 });
  } finally {
    release();
    try {
      await page.unroute(uploadPattern, uploadRoute);
      if (batchUrl) await page.unroute(batchUrl, delayedRoute);
      if (late.arrived) await expect.poll(() => late.finished, { message: 'OLD_GET_CLEANUP_FINISHED' }).toBe(true);
    } finally {
      page.off('response', onResponse);
      page.off('requestfailed', onFailed);
      page.off('requestfinished', onFinished);
    }
  }
});

for (const mode of ['PERSON', 'ROOM_BLOCK'] as const) {
  test(`RES-03 M4-R1：${mode} 首次入住前整单改期释放待入住段，曾入住后锁定`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page);
    const { rooms } = await inventory(page, 1);
    const room = rooms[0]!;
    const initial = await apiTeam(page, mode, 1);
    const placement = { clientId: crypto.randomUUID(), roomId: room.id, roomVersion: room.version, during: initial.during, allocationMode: 'EXCLUSIVE', ...(mode === 'PERSON' ? { mode, memberIds: initial.members.map(member => member.id) } : { mode, gender: 'MALE' }) };
    const allocated = ReservationResponseSchema.parse(await write(page, `/reservations/${initial.id}/allocation/commit`, { expectedVersion: initial.version, placements: [placement] })).reservation;
    await page.reload();
    await page.getByRole('button', { name: '修改团队名单', exact: true }).click();
    await expect(page.getByLabel('计划到达', { exact: true })).toBeEnabled();
    await expect(page.getByLabel('计划离开', { exact: true })).toBeEnabled();
    await expect(page.getByTestId('team-date-policy')).toContainText('重新分房');
    await page.getByLabel('计划到达', { exact: true }).fill(date(-1));
    await page.getByLabel('计划离开', { exact: true }).fill(date(2));
    await page.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
    await page.getByRole('button', { name: '保存订单修改', exact: true }).click();
    await expect(page.getByRole('heading', { name: '预订详情', exact: true })).toBeVisible();
    const changed = await latest(page, initial.id);
    expect(changed.during).toEqual({ from: date(-1), to: date(2) });
    expect(changed.members.map(member => member.id)).toEqual(initial.members.map(member => member.id));
    expect(changed.stays.map(stay => ({ id: stay.id, status: stay.status }))).toEqual(allocated.stays.map(stay => ({ id: stay.id, status: 'REPLACED' })));
    const currentRoom = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${room.id}`)).json()).room;
    const rearranged = ReservationResponseSchema.parse(await write(page, `/reservations/${initial.id}/allocation/commit`, { expectedVersion: changed.version, placements: [{ ...placement, clientId: crypto.randomUUID(), during: changed.during, roomVersion: currentRoom.version }] })).reservation;
    const stay = rearranged.stays.find(item => item.status === 'RESERVED')!;
    const checkedIn = StayOperationResponseSchema.parse(await write(page, `/reservations/${initial.id}/stays/check-in`, { expectedVersion: rearranged.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: stay.version }], occurrence: { kind: 'NOW' } })).reservation;
    await write(page, `/reservations/${initial.id}/stays/check-out`, { expectedVersion: checkedIn.version, selections: [{ scope: 'ROOM', stayId: stay.id, expectedStayVersion: checkedIn.stays.find(item => item.id === stay.id)!.version, returnCardIds: [], capacityDisposition: 'RELEASE' }], occurrence: { kind: 'NOW' } });
    await page.reload();
    await page.getByRole('button', { name: '修改团队名单', exact: true }).click();
    await expect(page.getByTestId('team-date-policy')).toContainText('已有实际入住历史');
    await expect(page.getByLabel('计划到达', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('计划离开', { exact: true })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('RES-03 M4-R1：团队住宿历史读取失败时日期保持锁定', async ({ page }) => {
  await login(page);
  const reservation = await apiTeam(page, 'ROOM_BLOCK', 1);
  await page.route(`**/api/reservations/${reservation.id}`, async route => {
    if (route.request().method() === 'GET') await route.abort('connectionfailed'); else await route.continue();
  }, { times: 1 });
  await page.getByRole('button', { name: '修改团队名单', exact: true }).click();
  await expect(page.getByTestId('team-date-policy')).toContainText('尚未确认入住历史');
  await expect(page.getByLabel('计划到达', { exact: true })).toBeDisabled();
  await expect(page.getByLabel('计划离开', { exact: true })).toBeDisabled();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: '重新核对入住历史', exact: true }).click();
  await expect(page.getByLabel('计划到达', { exact: true })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('RES-03 RES-07 M4-R1：最新历史读取不覆盖旧草稿订单版本', async ({ page }) => {
  await login(page);
  const reservation = await apiTeam(page, 'ROOM_BLOCK', 1);
  await page.getByRole('button', { name: '修改团队名单', exact: true }).click();
  await expect(page.getByLabel('计划到达', { exact: true })).toBeEnabled();
  const newerDraftId = crypto.randomUUID();
  const newerDraft = DraftResponseSchema.parse(await write(page, `/reservations/${reservation.id}/draft`, { draftId: newerDraftId, expectedVersion: reservation.version })).draft;
  const savedNewer = DraftResponseSchema.parse(await write(page, `/reservation-drafts/${newerDraftId}`, { expectedVersion: newerDraft.version, payload: { ...newerDraft.payload, remarks: '合成另一前台修改', members: newerDraft.payload.members.map(member => ({ ...member, document: { action: 'KEEP' } })) } }, 'PUT')).draft;
  await write(page, `/reservations/${reservation.id}/team-roster`, { expectedVersion: reservation.version, draftId: newerDraftId, draftVersion: savedNewer.version }, 'PUT');
  await page.getByLabel('计划离开', { exact: true }).fill(date(2));
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '草稿已保存' })).toBeVisible();
  const commit = page.waitForResponse(response => response.url().endsWith(`/reservations/${reservation.id}/team-roster`) && response.request().method() === 'PUT');
  await page.getByRole('button', { name: '保存订单修改', exact: true }).click();
  const response = await commit;
  expect(response.status()).toBe(409);
  expect((await response.json() as { code: string }).code).toBe('STALE_VERSION');
  await expect(page.getByRole('alert')).toBeVisible();
  const unchanged = await latest(page, reservation.id);
  expect(unchanged.during).toEqual(reservation.during);
  expect(unchanged.remarks).toBe('合成另一前台修改');
});
