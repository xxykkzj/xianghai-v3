import { expectSignedIn, logout } from './helpers/session.js';
import { expectTableHeaderContrast } from './helpers/contrast.js';
import { expect,test,type Locator,type Page } from '@playwright/test';
import { BuildingResponseSchema,FloorResponseSchema,RoomTypeResponseSchema,RoomResponseSchema,DraftResponseSchema,ReservationResponseSchema,StayOperationResponseSchema,SessionResponseSchema,StayWorklistResponseSchema } from '@hms/contracts';
async function login(page:Page,name='合成管理员'){await page.goto('/login');await page.getByLabel('合成身份').selectOption({label:name});await page.getByRole('button',{name:'使用合成身份进入'}).click();await expectSignedIn(page);}
function day(offset=0){const value=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const at=new Date(`${value}T00:00:00Z`);at.setUTCDate(at.getUTCDate()+offset);return at.toISOString().slice(0,10);}
async function write(page:Page,path:string,data:object,method:'POST'|'PUT'='POST'){
 const session=SessionResponseSchema.parse(await(await page.request.get('/api/session')).json());const response=await page.request.fetch(`/api${path}`,{method,data,headers:{origin:'http://127.0.0.1:5173','x-csrf-token':session.csrfToken,'idempotency-key':crypto.randomUUID()}});expect(response.ok(),`${path}: ${response.status()}`).toBe(true);return response.json() as Promise<unknown>;
}
async function setup(page:Page,count:number,kind:'OVERDUE'|'ARRIVAL'='OVERDUE'){
 const during=kind==='ARRIVAL'?{from:day(),to:day(1)}:{from:day(-3),to:day(-1)};
 const suffix=crypto.randomUUID().slice(0,8),mode=count?'PERSON':'ROOM_BLOCK',bedCount=Math.max(count,1);
 const building=BuildingResponseSchema.parse(await write(page,'/buildings',{name:`合成待办楼${suffix}`,keyMode:'NONE'})).building;
 const floor=FloorResponseSchema.parse(await write(page,'/floors',{buildingId:building.id,name:'合成待办层',sortOrder:1})).floor;
 const type=RoomTypeResponseSchema.parse(await write(page,'/room-types',{name:`合成待办型${suffix}`,defaultBedCount:bedCount,genderPolicy:'ANY',referencePriceCents:null})).roomType;
 const room=RoomResponseSchema.parse(await write(page,'/rooms',{buildingId:building.id,floorId:floor.id,roomTypeId:type.id,kind:'GUEST',number:kind==='ARRIVAL'?'合成待入住房':'合成逾期房',bedCount,genderPolicyOverride:null,lockCode:null,tags:[],position:null})).room;
 const members=Array.from({length:count},(_,i)=>({id:crypto.randomUUID(),personId:null,name:`合成仍在住客${i+1}`,gender:'MALE',phone:null,document:{action:'CLEAR'}})),draftId=crypto.randomUUID();
 const draft=DraftResponseSchema.parse(await write(page,`/reservation-drafts/${draftId}`,{expectedVersion:0,payload:{source:'FRONT_DESK',mode,during,contact:null,referrer:null,remarks:'合成逾期待办验收',members}},'PUT')).draft;
 const order=ReservationResponseSchema.parse(await write(page,'/reservations',{draftId,draftVersion:draft.version})).reservation;
 const allocated=ReservationResponseSchema.parse(await write(page,`/reservations/${order.id}/allocation/commit`,{expectedVersion:order.version,placements:[{clientId:crypto.randomUUID(),roomId:room.id,roomVersion:room.version,during:order.during,mode,allocationMode:'EXCLUSIVE',...(count?{memberIds:members.map(m=>m.id)}:{gender:'MALE'})}]})).reservation;
 const stay=allocated.stays[0]!;
 if(kind==='ARRIVAL')return {order:allocated,stay};
 const entered=StayOperationResponseSchema.parse(await write(page,`/reservations/${order.id}/stays/check-in`,{expectedVersion:allocated.version,selections:[{scope:'ROOM',stayId:stay.id,expectedStayVersion:stay.version}],occurrence:{kind:'BACKFILL',occurredAt:`${day(-3)}T03:00:00Z`,reason:'合成历史实际入住核对'}}));
 return {order:entered.reservation,stay:entered.reservation.stays[0]!};
}
async function worklistChange(page:Page,action:()=>Promise<unknown>,kind:string,limit:number){
 const responsePromise=page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==='/api/stay-worklist'&&(url.searchParams.get('kind')??'')===kind&&url.searchParams.get('limit')===String(limit)&&!url.searchParams.has('after');});
 await action();const response=await responsePromise;expect(response.status()).toBe(200);const body=StayWorklistResponseSchema.parse(await response.json());
 const panel=page.locator('#frontdesk-worklist');await expect(panel).toHaveAttribute('aria-busy','false');await expect(panel.locator('[data-testid^="work-item-"]')).toHaveCount(body.items.length);await expect(panel.getByRole('status').filter({hasText:'第 1 页'})).toBeVisible();return body;
}
const categoryLabels:Record<string,string>={ARRIVAL:'今日待入住',DEPARTURE:'今日计划离开',OVERDUE:'逾期未退',NO_SHOW_BLOCKED:'未到需处理',PENDING_RETURN:'原卡待收回'};
async function chooseCategory(panel:Locator,kind:string){
 const radio=panel.getByRole('radio',{name:categoryLabels[kind]!,exact:true});
 const label=radio.locator('..');await expect(label).toBeVisible();await label.click();await expect(radio).toBeChecked();
}
async function expectCategoryGeometry(panel:Locator,kind:string,vertical:boolean){
 const group=panel.getByRole('radiogroup',{name:'待办类别',exact:true});
 await expect(group.locator('.el-segmented__group')).toHaveClass(vertical?/el-segmented--vertical/:/el-segmented--horizontal/);
 const rectangles=[];
 for(const title of Object.values(categoryLabels)){
  const label=group.getByRole('radio',{name:title,exact:true}).locator('..');await expect(label).toBeVisible();
  const text=label.locator('.el-segmented__item-label');await expect(text).toHaveText(title);
  expect(await text.evaluate(element=>element.scrollWidth<=element.clientWidth),'Each actual category label fits without clipping').toBe(true);
  const rectangle=await label.boundingBox();if(!rectangle)throw new Error(`Missing category rectangle: ${title}`);rectangles.push(rectangle);
 }
 for(let a=0;a<rectangles.length;a++)for(let b=a+1;b<rectangles.length;b++){
  const left=rectangles[a]!,right=rectangles[b]!;
  const horizontal=Math.min(left.x+left.width,right.x+right.width)-Math.max(left.x,right.x);
  const overlap=Math.min(left.y+left.height,right.y+right.height)-Math.max(left.y,right.y);
  expect(horizontal>0&&overlap>0,'Actual category labels must not intersect').toBe(false);
 }
 const selected=group.getByRole('radio',{name:categoryLabels[kind]!,exact:true});
 await expect(selected).toBeChecked();await expect(selected.locator('..')).toHaveClass(/is-selected/);
 const thumb=group.locator('.el-segmented__item-selected');await expect(thumb).toBeVisible();
 await expect.poll(async()=>{
  const marker=await thumb.boundingBox(),item=await selected.locator('..').boundingBox();
  return marker&&item?Math.max(Math.abs(marker.x-item.x),Math.abs(marker.y-item.y),Math.abs(marker.width-item.width),Math.abs(marker.height-item.height)):Number.POSITIVE_INFINITY;
 },{message:'The selected background matches one actual category, never multiple rows'}).toBeLessThanOrEqual(1);
}
const workRows=(panel:Locator)=>panel.getByTestId('worklist-table').locator('.el-table__row');
async function workRowId(row:Locator){return row.locator('[data-testid^="work-item-"]').getAttribute('data-testid');}
async function findWorkItem(panel:Locator,id:string){
 for(let n=1;n<=20;n++){
  await expect(panel.getByRole('status').filter({hasText:`第 ${n} 页`})).toBeVisible();
  if(await panel.getByTestId(id).count())return panel.getByTestId(id);
  if(await panel.getByRole('button',{name:'下一页待办'}).isDisabled())break;
  await panel.getByRole('button',{name:'下一页待办'}).click();
 }
 throw new Error(`Real cursor pages did not contain owned work item: ${id}`);
}
test('STAY-08：360px前台逐人查看逾期、翻页完整可达，按房人数明确未登记且读取不退房',async({page})=>{
 test.setTimeout(60_000);await page.setViewportSize({width:360,height:780});await login(page);const known=await setup(page,21),unknown=await setup(page,0);await logout(page);
 const initial=await worklistChange(page,()=>login(page,'合成前台'),'ARRIVAL',100);expect(initial.items.length).toBeLessThanOrEqual(100);expect(initial.items.every(item=>item.kind==='ARRIVAL')).toBe(true);
 const panel=page.locator('#frontdesk-worklist');await expect(panel.getByLabel('每页待办数量')).toHaveValue('100');await expect(panel).toContainText('本页数量不代表今日总数');
 expect(await panel.evaluate(worklist => {
  const ledger = document.querySelector('[data-testid="card-ledger"]');
  return !!ledger && !!(ledger.compareDocumentPosition(worklist) & Node.DOCUMENT_POSITION_FOLLOWING);
 })).toBe(true);
 await worklistChange(page,()=>chooseCategory(panel,'OVERDUE'),'OVERDUE',100);
 await worklistChange(page,()=>panel.getByLabel('每页待办数量').selectOption('20'),'OVERDUE',20);await expect(panel.getByRole('button',{name:'上一页待办'})).toBeDisabled();
 const seen=new Set<string>(),names=new Set<string>();let unknownSeen=false,ended=false;const initialIds=await panel.locator('[data-testid^="work-item-"]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-testid')));
 for(let n=1;n<=20;n++){
  await expect(panel.getByRole('status').filter({hasText:`第 ${n} 页`})).toBeVisible();const items=workRows(panel);expect(await items.count()).toBeLessThanOrEqual(20);
  for(const row of await items.all()){const id=await workRowId(row);expect(id).not.toBeNull();expect(seen.has(id!)).toBe(false);seen.add(id!);if(id!.includes(known.stay.id)){const text=await row.innerText();expect(text).toContain('仍在住：');const personText=await row.getByTestId('work-person').textContent();const member=known.order.members.find(m=>personText===`仍在住：${m.name}`);expect(member).toBeDefined();names.add(member!.id);}if(id!.includes(unknown.stay.id)){await expect(row).toContainText('人数未登记');unknownSeen=true;}}
  if(n===2){await panel.getByRole('button',{name:'上一页待办'}).click();await expect(panel.getByRole('status').filter({hasText:'第 1 页'})).toBeVisible();expect(await panel.locator('[data-testid^="work-item-"]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-testid')))).toEqual(initialIds);await panel.getByRole('button',{name:'下一页待办'}).click();await expect(panel.getByRole('status').filter({hasText:'第 2 页'})).toBeVisible();}
  if(await panel.getByRole('button',{name:'下一页待办'}).isDisabled()){ended=true;break;}await panel.getByRole('button',{name:'下一页待办'}).click();
 }
 expect(ended).toBe(true);expect(names.size).toBe(21);expect(unknownSeen).toBe(true);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const unchanged=ReservationResponseSchema.parse(await(await page.request.get(`/api/reservations/${known.order.id}`)).json()).reservation;expect(unchanged.version).toBe(known.order.version);expect(unchanged.stays[0]!.occupants?.every(o=>o.status==='IN_HOUSE'&&o.actualCheckOutAt===null)).toBe(true);
});
test('STAY-08：类别与页量变化覆盖在途旧请求，失败清楚显示且刷新能恢复',async({page})=>{
 await login(page);await setup(page,1);const panel=page.locator('#frontdesk-worklist');await page.goto('/');await expect(panel.getByRole('status').filter({hasText:'第 1 页'})).toBeVisible();await worklistChange(page,()=>chooseCategory(panel,'OVERDUE'),'OVERDUE',100);
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let waiting=false,finished=false;
 await page.route('**/api/stay-worklist?**',async route=>{const url=new URL(route.request().url());if(url.searchParams.get('kind')==='ARRIVAL'&&!waiting){const response=await route.fetch();waiting=true;await gate;try{await route.fulfill({response});}finally{finished=true;}}else await route.continue();});
 try{await chooseCategory(panel,'ARRIVAL');await expect.poll(()=>waiting).toBe(true);await worklistChange(page,()=>chooseCategory(panel,'OVERDUE'),'OVERDUE',100);await expect(panel.getByRole('heading',{name:/^逾期未退/})).toBeVisible();release();await expect.poll(()=>finished).toBe(true);await expect(panel.getByRole('heading',{name:/^逾期未退/})).toBeVisible();await expect(panel.getByRole('heading',{name:/^今日待入住/})).toHaveCount(0);}finally{release();await page.unroute('**/api/stay-worklist?**');}
 let releaseSize!:()=>void;const sizeGate=new Promise<void>(resolve=>{releaseSize=resolve;});let sizeWaiting=false,sizeFinished=false;
 await page.route('**/api/stay-worklist?**',async route=>{const url=new URL(route.request().url());if(url.searchParams.get('limit')==='20'&&!sizeWaiting){const response=await route.fetch();sizeWaiting=true;await sizeGate;try{await route.fulfill({response});}finally{sizeFinished=true;}}else await route.continue();});
 try{
  await panel.getByLabel('每页待办数量').selectOption('20');await expect.poll(()=>sizeWaiting).toBe(true);
  const latest=await worklistChange(page,()=>panel.getByLabel('每页待办数量').selectOption('100'),'OVERDUE',100);
  const latestIds=latest.items.map(item=>`work-item-${item.stayId}-${item.kind}-${item.person?.occupantId??'room'}`);
  releaseSize();await expect.poll(()=>sizeFinished).toBe(true);await expect(panel.getByLabel('每页待办数量')).toHaveValue('100');
  expect(await panel.locator('[data-testid^="work-item-"]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-testid')))).toEqual(latestIds);await expect(panel.getByRole('button',{name:'上一页待办'})).toBeDisabled();
 }finally{releaseSize();await page.unroute('**/api/stay-worklist?**');}
 let failed=false;await page.route('**/api/stay-worklist?**',async route=>{failed=true;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({code:'PERSONAL_DATA_UNAVAILABLE',message:'个人资料暂时不可用，请联系管理员。',requestId:'synthetic-worklist'})});});
 await panel.getByRole('button',{name:'刷新待办'}).click();await expect.poll(()=>failed).toBe(true);await expect(panel.getByRole('alert')).toContainText('个人资料');await expect(panel.locator('[data-testid^="work-item-"]')).toHaveCount(0);await page.unroute('**/api/stay-worklist?**');await panel.getByRole('button',{name:'刷新待办'}).click();await expect(panel.getByRole('heading',{name:/^逾期未退/})).toBeVisible();
 const response=StayWorklistResponseSchema.parse(await(await page.request.get('/api/stay-worklist?kind=OVERDUE&limit=20')).json());expect(response.items.every(item=>item.kind==='OVERDUE')).toBe(true);
});

test('STAY-08：默认待入住，分类仍可翻完超过100人的真实待办，筛选页量清空旧页',async({page})=>{
 test.setTimeout(60_000);await page.setViewportSize({width:360,height:780});await login(page);
 const large=await setup(page,100),extra=await setup(page,1),arrival=await setup(page,1,'ARRIVAL');
 const initial=await worklistChange(page,()=>page.goto('/'),'ARRIVAL',100);expect(initial.items.every(item=>item.kind==='ARRIVAL')).toBe(true);
 const panel=page.locator('#frontdesk-worklist');await expect(panel.getByLabel('每页待办数量')).toHaveValue('100');await expect(panel).toContainText('本页数量不代表今日总数');
 for(const label of Object.values(categoryLabels))await expect(panel.getByRole('radio',{name:label,exact:true}).locator('..')).toBeVisible();
 await expect(panel.getByRole('radio',{name:'今日待入住',exact:true})).toBeChecked();
 const first=await worklistChange(page,()=>chooseCategory(panel,'OVERDUE'),'OVERDUE',100);expect(first.items).toHaveLength(100);expect(first.nextCursor).not.toBeNull();
 const ownedPeople=new Set<string>(),seen=new Set<string>();let ended=false;
 for(let n=1;n<=20;n++){
  await expect(panel.getByRole('status').filter({hasText:`第 ${n} 页`})).toBeVisible();const rows=workRows(panel);expect(await rows.count()).toBeLessThanOrEqual(100);
  await expect(panel.getByRole('heading',{name:'逾期未退',exact:true})).toBeVisible();
  for(const row of await rows.all()){
   const id=(await workRowId(row))!;expect(id).toContain('-OVERDUE-');expect(seen.has(id)).toBe(false);seen.add(id);
   if([large.stay.id,extra.stay.id].some(stayId=>id.startsWith(`work-item-${stayId}-OVERDUE-`))){ownedPeople.add(id);await expect(row).toContainText('仍在住：');}
  }
  if(await panel.getByRole('button',{name:'下一页待办'}).isDisabled()){ended=true;break;}await panel.getByRole('button',{name:'下一页待办'}).click();
 }
 expect(ended).toBe(true);expect(ownedPeople.size).toBe(101);await expect(panel.getByRole('button',{name:'上一页待办'})).toBeEnabled();
 await worklistChange(page,()=>panel.getByLabel('每页待办数量').selectOption('20'),'OVERDUE',20);await expect(panel.getByRole('button',{name:'上一页待办'})).toBeDisabled();
 await panel.getByRole('button',{name:'下一页待办'}).click();await expect(panel.getByRole('status').filter({hasText:'第 2 页'})).toBeVisible();await expect(panel.getByRole('button',{name:'上一页待办'})).toBeEnabled();
 const filtered=await worklistChange(page,()=>chooseCategory(panel,'ARRIVAL'),'ARRIVAL',20);expect(filtered.items.every(item=>item.kind==='ARRIVAL')).toBe(true);await expect(panel.getByRole('button',{name:'上一页待办'})).toBeDisabled();await expect(panel.getByRole('heading',{name:/^逾期未退/})).toHaveCount(0);
 const arrivalId=`work-item-${arrival.stay.id}-ARRIVAL-${arrival.stay.occupants![0]!.id}`;
 await expect(await findWorkItem(panel,arrivalId)).toBeVisible();ownedPeople.add(arrivalId);expect(ownedPeople.size).toBe(102);
 const arrivalRow=workRows(panel).filter({has:page.getByTestId(arrivalId)});
 await expect(arrivalRow.getByRole('link',{name:'办理',exact:true})).toHaveAttribute('href',`/reservations/${arrival.order.id}#stay-${arrival.stay.id}`);
 await arrivalRow.locator('.el-table__expand-icon').click();const expanded=panel.locator('.el-table__expanded-cell').filter({hasText:arrival.order.reference});await expect(expanded).toContainText(arrival.order.during.from);await expect(expanded).toContainText(arrival.order.during.to);
 await worklistChange(page,()=>panel.getByLabel('每页待办数量').selectOption('100'),'ARRIVAL',100);await expect(panel.getByRole('button',{name:'上一页待办'})).toBeDisabled();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await findWorkItem(panel,arrivalId);
 await page.setViewportSize({width:1440,height:900});await expect(panel.getByRole('columnheader',{name:'订单',exact:true})).toBeVisible();
 const orderReference=workRows(panel).filter({has:page.getByTestId(arrivalId)}).locator('span[title]');await expect(orderReference).toHaveText(`XH-${arrival.order.reference.slice(3,11).toUpperCase()}`);await expect(orderReference).toHaveAttribute('title',arrival.order.reference);
 for(const f of [large,extra,arrival]){const actual=ReservationResponseSchema.parse(await(await page.request.get(`/api/reservations/${f.order.id}`)).json()).reservation;expect(actual.version).toBe(f.order.version);expect(actual.stays).toEqual(f.order.stays);}
});

test('STAY-08：360/390/1440px五类真实标签不重叠，方向键选中与20/100项读取一致',async({page})=>{
 await worklistChange(page,()=>login(page,'合成前台'),'ARRIVAL',100);
 const panel=page.locator('#frontdesk-worklist');
 for(const width of [360,390,1440]){
  await page.setViewportSize({width,height:width===1440?900:844});
  const vertical=width<768,arrival=panel.getByRole('radio',{name:'今日待入住',exact:true});
  if(!await arrival.isChecked())await worklistChange(page,()=>chooseCategory(panel,'ARRIVAL'),'ARRIVAL',100);
  await expectCategoryGeometry(panel,'ARRIVAL',vertical);
  await expectTableHeaderContrast(page.getByTestId('worklist-table'));
  await arrival.focus();await expect(arrival).toBeFocused();
  await worklistChange(page,()=>page.keyboard.press(vertical?'ArrowDown':'ArrowRight'),'DEPARTURE',100);
  await expect(panel.getByRole('radio',{name:'今日计划离开',exact:true})).toBeFocused();await expectCategoryGeometry(panel,'DEPARTURE',vertical);
  await worklistChange(page,()=>page.keyboard.press(vertical?'ArrowUp':'ArrowLeft'),'ARRIVAL',100);
  await expect(arrival).toBeFocused();await expectCategoryGeometry(panel,'ARRIVAL',vertical);
  for(const kind of ['OVERDUE','NO_SHOW_BLOCKED','PENDING_RETURN']){
   const response=await worklistChange(page,()=>chooseCategory(panel,kind),kind,100);
   expect(response.items.every(item=>item.kind===kind)).toBe(true);await expectCategoryGeometry(panel,kind,vertical);
  }
  await worklistChange(page,()=>panel.getByLabel('每页待办数量').selectOption('20'),'PENDING_RETURN',20);
  await expect(panel.getByRole('button',{name:'上一页待办'})).toBeDisabled();await expectCategoryGeometry(panel,'PENDING_RETURN',vertical);
  await worklistChange(page,()=>panel.getByLabel('每页待办数量').selectOption('100'),'PENDING_RETURN',100);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
});
