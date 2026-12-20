import { expectSignedIn, logout } from './helpers/session.js';
import { expect, test, type Page } from '@playwright/test';
import { syntheticPrintedCardNumber } from './card-fixtures';
import { acknowledgeSetupRisk } from './card-risk-fixtures';
import { KeyCardsResponseSchema, BuildingResponseSchema, FloorResponseSchema, RoomResponseSchema, RoomTypeResponseSchema, ReservationResponseSchema, DraftResponseSchema, SessionResponseSchema } from '@hms/contracts';

async function login(page: Page, name = '合成管理员') {
  await page.goto('/login'); await page.getByLabel('合成身份').selectOption({ label: name });
  await page.getByRole('button', { name: '使用合成身份进入' }).click();
  await expectSignedIn(page);
}
function businessDate(offset = 0) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const date = new Date(`${today}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + offset); return date.toISOString().slice(0, 10);
}
async function write(page: Page, path: string, data: object, method: 'POST' | 'PUT' = 'POST') {
  const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
  const response = await page.request.fetch(`/api${path}`, { method, data, headers: { origin: 'http://127.0.0.1:5173', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() } });
  const body: unknown = await response.json(); const code=body&&typeof body==='object'&&'code'in body?String(body.code):'NO_ERROR_CODE';
  expect(response.ok(), `${method} ${path}: ${response.status()} ${code}`).toBe(true); return body;
}
async function setup(page: Page, keyMode: 'NONE' | 'MANUAL' = 'NONE', shared = false, during = { from: businessDate(), to: businessDate(3) }) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const building = BuildingResponseSchema.parse(await write(page, '/buildings', { name: `合成住宿${suffix}`, keyMode })).building;
  const floor = FloorResponseSchema.parse(await write(page, '/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 })).floor;
  const roomType = RoomTypeResponseSchema.parse(await write(page, '/room-types', { name: `合成住宿型${suffix}`, defaultBedCount: 3, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
  const rooms = [];
  for (const number of ['合成甲房', '合成乙房', '合成丙房', '合成丁房']) rooms.push(RoomResponseSchema.parse(await write(page, '/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: roomType.id, kind: 'GUEST', number, bedCount: 3, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room);
  const members = ['合成入住甲', '合成入住乙', '合成未到丙'].map((name) => ({ id: crypto.randomUUID(), personId: null, name, gender: 'MALE', phone: null, document: { action: 'CLEAR' } }));
  const draftId = crypto.randomUUID();
  const draft = DraftResponseSchema.parse(await write(page, `/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, remarks: '合成M3前台演练', members } }, 'PUT')).draft;
  const reservation = ReservationResponseSchema.parse(await write(page, '/reservations', { draftId, draftVersion: draft.version })).reservation;
  const placed = ReservationResponseSchema.parse(await write(page, `/reservations/${reservation.id}/allocation/commit`, { expectedVersion: reservation.version, placements: [
    { clientId: crypto.randomUUID(), roomId: rooms[0]!.id, roomVersion: rooms[0]!.version, during: reservation.during, mode: 'PERSON', allocationMode: shared ? 'SHARED' : 'EXCLUSIVE', memberIds: members.slice(0, 2).map((member) => member.id) },
    { clientId: crypto.randomUUID(), roomId: rooms[1]!.id, roomVersion: rooms[1]!.version, during: reservation.during, mode: 'PERSON', allocationMode: 'EXCLUSIVE', memberIds: [members[2]!.id] },
  ] })).reservation;
  await page.goto(`/reservations/${reservation.id}`);
  await expect(page.getByRole('heading', { name: '住宿办理', exact: true })).toBeVisible();
  return { reservation: placed, rooms, members, building };
}

test.describe.configure({ mode: 'default' });

test('STAY-01 STAY-02：360px 部分按人入住、退一人仍保留同房在住者和另一房待到', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 }); await login(page);
  const fixture = await setup(page, 'NONE', true);
  const stay = fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[0]!.id)!;
  const room = page.getByTestId(`stay-${stay.id}`);
  await room.getByRole('button', { name: '办理入住', exact: true }).click();
  await page.getByLabel('按人选择', { exact: true }).check();
  await page.getByLabel('办理 合成入住甲', { exact: true }).check();
  await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
  await expect(room).toContainText('在住 1 人');
  await room.getByRole('button', { name: '办理入住', exact: true }).click();
  await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
  await expect(room).toContainText('在住 2 人');
  await room.getByRole('button', { name: '办理退房', exact: true }).click();
  await page.getByLabel('按人选择', { exact: true }).check();
  await page.getByLabel('办理 合成入住甲', { exact: true }).check();
  await page.getByRole('button', { name: '确认办理退房', exact: true }).click();
  await expect(room).toContainText('在住 1 人');
  await expect(room).toContainText('合成入住乙');
  const waiting = fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[1]!.id)!;
  await expect(page.getByTestId(`stay-${waiting.id}`)).toContainText('待入住');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('STAY-01 KEY-03 KEY-09：人工卡未登记拒绝入住，逐张登记后入住且退房仍待收回', async ({ page }) => {
  await login(page); const fixture = await setup(page, 'MANUAL');
  const printedNumber = syntheticPrintedCardNumber(test.info(), 1);
  const stay = fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[0]!.id)!;
  const room = page.getByTestId(`stay-${stay.id}`);
  await room.getByRole('button', { name: '办理入住', exact: true }).click();
  await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('房卡');
  await page.getByRole('button', { name: '关闭办理', exact: true }).click();
  await room.getByRole('button', { name: '登记人工房卡', exact: true }).click();
  await page.getByLabel('卡面印刷号码', { exact: true }).fill(printedNumber);
  await page.getByLabel('有效期开始（北京时间）', { exact: true }).fill(`${businessDate()}T00:00`);
  await page.getByLabel('有效期结束（北京时间）', { exact: true }).fill(`${businessDate(3)}T12:00`);
  await page.getByLabel('已在必达软件完成制卡并核对有效期').check();
  await page.getByRole('button', { name: '确认登记已制卡', exact: true }).click();
  await expect(room).toContainText(`NO.${printedNumber}`);
  await room.getByRole('button', { name: '办理入住', exact: true }).click();
  await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
  await expect(room).toContainText('在住 2 人');
  await room.getByRole('button', { name: '办理退房', exact: true }).click();
  await page.getByRole('button', { name: '确认办理退房', exact: true }).click();
  await expect(room).toContainText('已退房');
  await page.getByRole('navigation', { name: '工作导航', exact: true }).getByRole('link', { name: '房卡汇总', exact: true }).click();
  await page.getByRole('navigation', { name: '同组导航', exact: true }).getByRole('link', { name: '房卡清单', exact: true }).click();
  await expect(page.getByTestId('key-card-list')).toContainText(`NO.${printedNumber}`);
  await expect(page.getByTestId('key-card-list')).toContainText('待收回');
});

test('KEY-06：管理员保存房卡失效时刻，前台只能查看待办', async ({ page }) => {
  await login(page); await page.goto('/stay-settings');
  await expect(page.getByRole('heading', { name: '房卡失效时间', exact: true })).toBeVisible();
  const expiry = page.getByLabel('房卡离店失效时刻');
  const original = await expiry.inputValue();
  const next = original === '12:00' ? '13:00' : '12:00';
  await expiry.fill(next);
  await page.getByLabel('修改原因').fill('合成失效时间调整');
  await page.getByRole('button', { name: '保存房卡失效时间', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '房卡失效时间已保存' })).toBeVisible();
  await page.reload(); await expect(expiry).toHaveValue(next);
  await expiry.fill(original);
  await page.getByLabel('修改原因').fill('合成失效时间恢复');
  await page.getByRole('button', { name: '保存房卡失效时间', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '房卡失效时间已保存' })).toBeVisible();
  await logout(page); await login(page, '合成前台');
  await page.goto('/stay-settings'); await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面' })).toBeVisible();
  await page.goto('/'); await expect(page.getByRole('heading', { name: '前台待办', exact: true })).toBeVisible();
});


test('STAY-04 STAY-06：同日连续换房与退房保留零晚历史、原段不能未使用', async ({ page }) => {
  test.setTimeout(60_000);
  const day = businessDate(-1), end = new Date(`${day}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 3);
  const backfillAt = async (hour: number) => {
    await page.getByLabel('补登记过去实际发生的操作').check();
    await page.getByLabel('实际发生时间（北京时间）').fill(`${day}T${hour}:00`);
    await page.getByLabel('补登记原因', { exact: true }).fill('合成同日历史补登记');
  };
  await login(page); const fixture = await setup(page, 'NONE', false, { from: day, to: end.toISOString().slice(0, 10) });
  let currentId = fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[0]!.id)!.id;
  await page.getByTestId(`stay-${currentId}`).getByRole('button', { name: '办理入住', exact: true }).click();
  await backfillAt(10);
  await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
  for (const [index, target] of fixture.rooms.slice(2).entries()) {
    await page.getByTestId(`stay-${currentId}`).getByRole('button', { name: '换房', exact: true }).click();
    await page.getByLabel('目标房间', { exact: true }).selectOption(target.id);
    await page.getByLabel('办理原因', { exact: true }).fill('合成同日换房演练');
    await backfillAt(11 + index);
    await page.getByRole('button', { name: '核查换房', exact: true }).click();
    await expect(page.getByTestId('stay-preview')).toContainText('可以确认');
    await page.getByRole('button', { name: '确认换房', exact: true }).click();
    await expect(page.getByTestId(`stay-${currentId}`)).toContainText('0 晚');
    const data = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${fixture.reservation.id}`)).json()).reservation;
    const targetStay = data.stays.find((stay) => stay.roomId === target.id && stay.status === 'IN_HOUSE');
    expect(targetStay).toBeDefined(); currentId = targetStay!.id;
    await expect(page.getByTestId(`stay-${currentId}`)).toContainText('在住 2 人');
  }
  const last = page.getByTestId(`stay-${currentId}`);
  await last.getByRole('button', { name: '办理退房', exact: true }).click();
  await backfillAt(13);
  await page.getByRole('button', { name: '确认办理退房', exact: true }).click();
  await expect(last).toContainText('同日实际使用 · 0 晚');
  await expect(page.getByTestId('stay-operation-result')).toContainText('清扫');
  const original = page.getByTestId(`stay-${fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[0]!.id)!.id}`);
  await expect(original.getByRole('button', { name: '更正未使用', exact: true })).toBeDisabled();
  const saved = ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${fixture.reservation.id}`)).json()).reservation;
  const historyRooms = [fixture.rooms[0]!, ...fixture.rooms.slice(2)];
  for (const [index, room] of historyRooms.entries()) {
    expect(saved.stays.find(stay => stay.roomId === room.id)).toMatchObject({
      status: index === 2 ? 'CHECKED_OUT' : 'MOVED', during: { from: day, to: day }, emptyOn: day,
      actualCheckInAt: new Date(`${day}T${10 + index}:00:00+08:00`).toISOString(),
      actualCheckOutAt: new Date(`${day}T${11 + index}:00:00+08:00`).toISOString(),
    });
  }
});

test('STAY-05 STAY-09：未使用必须原因，真实提交响应丢失后刷新核对', async ({ page }) => {
  await login(page); const fixture = await setup(page);
  const stay = fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[0]!.id)!;
  const room = page.getByTestId(`stay-${stay.id}`);
  await room.getByRole('button', { name: '更正未使用', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认未使用', exact: true })).toBeDisabled();
  await page.getByLabel('办理原因', { exact: true }).fill('合成访客没有实际到达');
  await page.route(`**/api/reservations/${fixture.reservation.id}/stays/${stay.id}/unused`, async (route) => { await route.fetch(); await route.abort('connectionfailed'); }, { times: 1 });
  await page.getByRole('button', { name: '确认未使用', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('结果待核对');
  expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain('合成访客没有实际到达');
  await page.reload(); await page.getByRole('button', { name: '用原请求核对' }).click();
  await expect(room.locator('.room-state')).toHaveText('未使用');
  const other = fixture.reservation.stays.find((item) => item.roomId === fixture.rooms[1]!.id)!;
  await expect(page.getByTestId(`stay-${other.id}`)).toContainText('待入住');
});


async function latest(page: Page, id: string) { return ReservationResponseSchema.parse(await (await page.request.get(`/api/reservations/${id}`)).json()).reservation; }
async function registerManual(page: Page, stayId: string, printedCardNumber: string, issueKind: 'NEW' | 'COPY' = 'NEW') {
  await page.getByTestId(`stay-${stayId}`).getByRole('button', { name: '登记人工房卡', exact: true }).click();
  await page.getByLabel('卡面印刷号码', { exact: true }).fill(printedCardNumber);
  await page.getByRole('combobox', { name: '制卡方式（按实际操作）', exact: true }).selectOption(issueKind);
  await page.getByLabel('有效期开始（北京时间）', { exact: true }).fill(`${businessDate()}T00:00`);
  await page.getByLabel('有效期结束（北京时间）', { exact: true }).fill(`${businessDate(3)}T23:59`);
  await page.getByLabel('已在必达软件完成制卡并核对有效期').check();
  await page.getByRole('button', { name: '确认登记已制卡', exact: true }).click();
  await expect(page.getByTestId(`stay-${stayId}`)).toContainText(`NO.${printedCardNumber}`);
}

test('STAY-03：续住先列具体冲突，确认只延长选中住宿段', async ({ page }) => {
  await login(page); const fixture = await setup(page);
  const stay = fixture.reservation.stays.find(item=>item.roomId===fixture.rooms[0]!.id)!;
  const room = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${stay.roomId}`)).json()).room;
  await write(page, `/rooms/${stay.roomId}/closures`, { expectedVersion:room.version, during:{from:businessDate(4),to:businessDate(6)},type:'MAINTENANCE',reason:'合成续住冲突演练' });
  const card = page.getByTestId(`stay-${stay.id}`);
  await card.getByRole('button',{name:'续住',exact:true}).click();
  await page.getByLabel('新的离开日期').fill(businessDate(5));
  await page.getByLabel('办理原因',{exact:true}).fill('合成部分房间续住');
  await page.getByRole('button',{name:'核查续住',exact:true}).click();
  await expect(page.getByTestId('stay-preview')).toContainText('当前方案不能确认');
  await expect(page.getByTestId('stay-preview')).toContainText(businessDate(4));
  await expect(page.getByRole('button',{name:'确认续住',exact:true})).toHaveCount(0);
  expect((await latest(page,fixture.reservation.id)).stays.find(row=>row.id===stay.id)?.during.to).toBe(businessDate(3));
  await page.getByLabel('新的离开日期').fill(businessDate(4));
  await page.getByRole('button',{name:'核查续住',exact:true}).click();
  await expect(page.getByTestId('stay-preview')).toContainText('可以确认');
  await page.getByRole('button',{name:'确认续住',exact:true}).click();
  await expect(card).toContainText(`${businessDate()} 至 ${businessDate(4)}`);
  const after=await latest(page,fixture.reservation.id);
  expect(after.stays.find(row=>row.roomId===fixture.rooms[1]!.id)?.during.to).toBe(businessDate(3));
});

test('STAY-02：包房末人离开必须明确容量去向，保留容量仍显示零在住', async ({ page }) => {
  await login(page); const fixture=await setup(page);
  const stay=fixture.reservation.stays.find(row=>row.roomId===fixture.rooms[0]!.id)!;
  const card=page.getByTestId(`stay-${stay.id}`);
  await card.getByRole('button',{name:'办理入住',exact:true}).click();
  await page.getByRole('button',{name:'确认办理入住',exact:true}).click();
  await expect(card).toContainText('在住 2 人');
  await card.getByRole('button',{name:'办理退房',exact:true}).click();
  await page.getByLabel('按人选择',{exact:true}).check();
  await page.getByLabel('办理 合成入住甲',{exact:true}).check();
  await page.getByLabel('办理 合成入住乙',{exact:true}).check();
  await expect(page.getByRole('button',{name:'确认办理退房',exact:true})).toBeDisabled();
  await page.getByLabel('保留本房预留容量',{exact:true}).check();
  await page.getByRole('button',{name:'确认办理退房',exact:true}).click();
  await expect(card).toContainText('实际使用后保留包房');
  await expect(card).toContainText('在住 0 人');
  const after=await latest(page,fixture.reservation.id), kept=after.stays.find(row=>row.id===stay.id)!;
  expect(kept.capacityRetained).toBe(true); expect(kept.heldBedIds).toHaveLength(3);
  expect(kept.status).toBe('RESERVED');
  await card.getByRole('button',{name:'结束本房并释放容量',exact:true}).click();
  await page.getByRole('button',{name:'确认释放保留容量',exact:true}).click();
  await expect(card).not.toContainText('实际使用后保留包房');
  const released=(await latest(page,fixture.reservation.id)).stays.find(row=>row.id===stay.id)!;
  expect(released.capacityRetained).toBe(false);expect(released.status).toBe('CHECKED_OUT');
  const freed=RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${stay.roomId}?date=${businessDate()}`)).json()).room;
  expect(freed.state.heldBeds).toBe(0);expect(released.actualCheckOutAt).toBe(kept.actualCheckOutAt);
  expect(after.stays.find(row=>row.roomId===fixture.rooms[1]!.id)?.status).toBe('RESERVED');
});

test('STAY-04 KEY-08 KEY-09：换房提示原卡仍有效，逐卡收回与人工目标卡明确确认各自记录', async ({ page }) => {
  test.setTimeout(60_000); await login(page);const fixture=await setup(page,'MANUAL');
  const stay=fixture.reservation.stays.find(row=>row.roomId===fixture.rooms[0]!.id)!;
  const card=page.getByTestId(`stay-${stay.id}`),oldSerial=syntheticPrintedCardNumber(test.info(), 2), targetNumber=syntheticPrintedCardNumber(test.info(), 3);
  await registerManual(page,stay.id,oldSerial);
  await card.getByRole('button',{name:'办理入住',exact:true}).click();
  await page.getByRole('button',{name:'确认办理入住',exact:true}).click();
  await expect(card).toContainText('在住 2 人');
  await card.getByRole('button',{name:'换房',exact:true}).click();
  await expect(page.getByText('原住宿仍有未收回或遗失卡。',{exact:false})).toBeVisible();
  await page.getByLabel('办理原因',{exact:true}).fill('合成先核对原卡风险');
  await expect(page.getByRole('button',{name:'核查换房',exact:true})).toBeEnabled();
  const scopedCards=page.waitForResponse(response=>response.url().includes(`/api/key-cards?stayId=${stay.id}`));
  await page.getByRole('link',{name:'前往原房卡清单',exact:true}).click();
  expect((await scopedCards).ok()).toBe(true);
  const original=page.locator('tr[data-testid^="key-card-"]').filter({has:page.getByRole('heading',{name:`卡面号 NO.${oldSerial}`,exact:true})});
  await original.getByRole('button',{name:'登记已收卡',exact:true}).click();
  await expect(page.getByRole('button',{name:'确认房卡登记',exact:true})).toBeDisabled();
  await page.getByLabel('已实际收回并完成线下房卡处理').check();
  await page.getByRole('button',{name:'确认房卡登记',exact:true}).click();
  await expect(original).toContainText('已收回');
  await page.goto(`/reservations/${fixture.reservation.id}`);
  await card.getByRole('button',{name:'换房',exact:true}).click();
  await page.getByLabel('目标房间',{exact:true}).selectOption(fixture.rooms[2]!.id);
  await page.getByLabel('卡面印刷号码',{exact:true}).fill(targetNumber);
  await page.getByLabel('有效期开始（北京时间）',{exact:true}).fill(`${businessDate()}T00:00`);
  await page.getByLabel('有效期结束（北京时间）',{exact:true}).fill(`${businessDate(3)}T23:59`);
  await page.getByLabel('办理原因',{exact:true}).fill('合成人工换房');
  await page.getByRole('button',{name:'核查换房',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('制卡');
  expect((await latest(page,fixture.reservation.id)).stays.find(row=>row.id===stay.id)?.status).toBe('IN_HOUSE');
  await page.getByLabel('已在必达软件完成制卡并核对有效期').check();
  await page.getByRole('button',{name:'核查换房',exact:true}).click();
  await expect(page.getByTestId('stay-preview')).toContainText('可以确认');
  await page.getByRole('button',{name:'确认换房',exact:true}).click();
  await expect(card).toContainText('已换房');
  const after=await latest(page,fixture.reservation.id),target=after.stays.find(row=>row.roomId===fixture.rooms[2]!.id)!;
  await expect(page.getByTestId(`stay-${target.id}`)).toContainText(`NO.${targetNumber}`);
  expect(target.previousStayId).toBe(stay.id);expect(target.status).toBe('IN_HOUSE');
});

test('STAY-02 STAY-05：按房批量入住，已入住未用不清扫，已退后更正保留实际退房', async ({ page }) => {
  await login(page);const fixture=await setup(page);
  await page.getByText('按房间批量办理',{exact:true}).click();
  await page.getByLabel('选择 ' + fixture.building.name + '/合成甲房 批量办理',{exact:true}).check();
  await page.getByLabel('选择 ' + fixture.building.name + '/合成乙房 批量办理',{exact:true}).check();
  await page.getByRole('button',{name:'确认所选房间入住',exact:true}).click();
  const first=fixture.reservation.stays.find(row=>row.roomId===fixture.rooms[0]!.id)!;
  const second=fixture.reservation.stays.find(row=>row.roomId===fixture.rooms[1]!.id)!;
  const firstCard=page.getByTestId(`stay-${first.id}`),secondCard=page.getByTestId(`stay-${second.id}`);
  await expect(firstCard).toContainText('在住 2 人');await expect(secondCard).toContainText('在住 1 人');
  await firstCard.getByRole('button',{name:'更正未使用',exact:true}).click();
  await page.getByLabel('办理原因',{exact:true}).fill('合成已登记入住但实际未使用');
  await page.getByRole('button',{name:'确认未使用',exact:true}).click();
  await expect(firstCard.locator('.room-state')).toHaveText('未使用');
  await expect(page.getByTestId('stay-operation-result')).not.toContainText('清扫：');
  await secondCard.getByRole('button',{name:'办理退房',exact:true}).click();
  await page.getByRole('button',{name:'确认办理退房',exact:true}).click();
  await expect(secondCard).toContainText('已退房');
  const departed=(await latest(page,fixture.reservation.id)).stays.find(row=>row.id===second.id)!;
  expect(departed.actualCheckOutAt).not.toBeNull();
  await secondCard.getByRole('button',{name:'更正未使用',exact:true}).click();
  await expect(page.getByText('只更正此条历史与统计；原退房和清扫记录保留，不改变房间的新住客。',{exact:true})).toBeVisible();
  await page.getByLabel('办理原因',{exact:true}).fill('合成历史统计更正');
  await page.getByRole('button',{name:'确认未使用',exact:true}).click();
  await expect(secondCard.locator('.room-state')).toHaveText('未使用');
  expect((await latest(page,fixture.reservation.id)).stays.find(row=>row.id===second.id)?.actualCheckOutAt).toBe(departed.actualCheckOutAt);
});


test('STAY-02：包房仍有同房待到者，退实际末人无需虚假容量抉择', async ({page})=>{
  await login(page);const fixture=await setup(page);
  const stay=fixture.reservation.stays.find(row=>row.roomId===fixture.rooms[0]!.id)!;
  const card=page.getByTestId(`stay-${stay.id}`);
  await card.getByRole('button',{name:'办理入住',exact:true}).click();
  await page.getByLabel('按人选择',{exact:true}).check();
  await page.getByLabel('办理 合成入住甲',{exact:true}).check();
  await page.getByRole('button',{name:'确认办理入住',exact:true}).click();
  await expect(card).toContainText('在住 1 人 · 待入住 1 人');
  await card.getByRole('button',{name:'办理退房',exact:true}).click();
  await page.getByLabel('按人选择',{exact:true}).check();
  await page.getByLabel('办理 合成入住甲',{exact:true}).check();
  await expect(page.getByLabel('保留本房预留容量',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('结束本房并释放容量',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'确认办理退房',exact:true}).click();
  await expect(card).toContainText('在住 0 人 · 待入住 1 人');
  const after=(await latest(page,fixture.reservation.id)).stays.find(row=>row.id===stay.id)!;
  expect(after.capacityRetained).toBe(false);expect(after.status).toBe('RESERVED');expect(after.heldBedIds).toHaveLength(3);
  expect(after.occupants?.find(row=>row.memberId===fixture.members[1]!.id)?.status).toBe('RESERVED');
});

test('STAY-02：整房退房明确提示结束同房待到安排，确认后确实释放', async ({page})=>{
  await login(page);const fixture=await setup(page);
  const stay=fixture.reservation.stays.find(row=>row.roomId===fixture.rooms[0]!.id)!;
  const card=page.getByTestId(`stay-${stay.id}`);
  await card.getByRole('button',{name:'办理入住',exact:true}).click();
  await page.getByLabel('按人选择',{exact:true}).check();
  await page.getByLabel('办理 合成入住甲',{exact:true}).check();
  await page.getByRole('button',{name:'确认办理入住',exact:true}).click();
  await expect(card).toContainText('在住 1 人 · 待入住 1 人');
  await card.getByRole('button',{name:'办理退房',exact:true}).click();
  const warning=page.getByTestId('whole-room-pending-warning');
  await expect(warning).toContainText('1 位待到访客的安排也会结束');
  await expect(warning).toContainText('合成入住乙');
  await expect(warning).toContainText('保留待到安排，请改选“按人选择”');
  await page.getByRole('button',{name:'确认办理退房',exact:true}).click();
  await expect(card.locator('.room-state')).toHaveText('已退房');
  const after=(await latest(page,fixture.reservation.id)).stays.find(row=>row.id===stay.id)!;
  expect(after.occupants?.find(row=>row.memberId===fixture.members[1]!.id)?.status).toBe('UNUSED');
  expect(after.occupants?.find(row=>row.memberId===fixture.members[1]!.id)?.actualCheckInAt).toBeNull();
  const room=RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${stay.roomId}?date=${businessDate()}`)).json()).room;
  expect(room.state.heldBeds).toBe(0);
});


test('KEY-02 KEY-03 KEY-07 Q5：人工首张按实际增制，同房另一订单新制及后续新制均保留旧卡', async ({ page }) => {
  await login(page); const fixture = await setup(page, 'MANUAL', true);
  const firstStay = fixture.reservation.stays.find(stay => stay.roomId === fixture.rooms[0]!.id)!;
  const firstNumber = syntheticPrintedCardNumber(test.info(), 21);
  await registerManual(page, firstStay.id, firstNumber, 'COPY');
  await page.getByTestId(`stay-${firstStay.id}`).getByRole('button', { name: '办理入住', exact: true }).click();
  await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
  await expect(page.getByTestId(`stay-${firstStay.id}`)).toContainText('在住 2 人');
  const memberId = crypto.randomUUID(), draftId = crypto.randomUUID();
  const draft = DraftResponseSchema.parse(await write(page, `/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during: fixture.reservation.during, contact: null, referrer: null, remarks: '合成 Q5 同房独立订单', members: [{ id: memberId, personId: null, name: '合成同房新增', gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] } }, 'PUT')).draft;
  const created = ReservationResponseSchema.parse(await write(page, '/reservations', { draftId, draftVersion: draft.version })).reservation;
  const room = RoomResponseSchema.parse(await (await page.request.get(`/api/rooms/${firstStay.roomId}`)).json()).room;
  const second = ReservationResponseSchema.parse(await acknowledgeSetupRisk(page, `/reservations/${created.id}/allocation/commit`, { expectedVersion: created.version, placements: [{ clientId: crypto.randomUUID(), roomId: room.id, roomVersion: room.version, during: created.during, mode: 'PERSON', allocationMode: 'SHARED', memberIds: [memberId] }] })).reservation;
  const secondStay = second.stays[0]!;
  await page.goto(`/reservations/${second.id}`);
  await registerManual(page, secondStay.id, syntheticPrintedCardNumber(test.info(), 22), 'NEW');
  await registerManual(page, secondStay.id, syntheticPrintedCardNumber(test.info(), 23), 'NEW');
  const cards = KeyCardsResponseSchema.parse(await (await page.request.get(`/api/key-cards?reservationId=${second.id}`)).json()).cards;
  expect(cards).toHaveLength(2);
  expect(cards.every(card => card.issueKind === 'NEW' && card.state === 'ISSUED' && card.source === 'MANUAL' && card.chipSerial === null && card.issuedBy !== null)).toBe(true);
  const original = KeyCardsResponseSchema.parse(await (await page.request.get(`/api/key-cards?reservationId=${fixture.reservation.id}`)).json()).cards;
  expect(original).toHaveLength(1);
  expect(original[0]).toMatchObject({ issueKind: 'COPY', state: 'ISSUED', printedCardNumber: `NO.${firstNumber}`, chipSerial: null });
  expect((await latest(page, fixture.reservation.id)).stays.find(stay => stay.id === firstStay.id)?.status).toBe('IN_HOUSE');
  await page.goto(`/key-cards?stay=${secondStay.id}`);
  await expect(page.getByTestId('key-card-list')).toContainText('登记发卡人');
  await expect(page.getByTestId('key-card-list')).toContainText('发卡时间');
  await expect(page.getByTestId('key-card-list').getByRole('button', { name: '补填卡面号', exact: true })).toHaveCount(0);
  await expect(page.getByText('开卡成功', { exact: false })).toHaveCount(0);
  await expect(page.getByText('读卡器', { exact: false })).toHaveCount(0);
});


test('KEY-06：人工续住提示按新日期重新制卡且保留原卡实际期限', async ({ page }, info) => {
  await login(page); const fixture=await setup(page,'MANUAL'),stay=fixture.reservation.stays[0]!;
  const originalUntil=`${businessDate(3)}T12:00:00+08:00`;
  await write(page,`/reservations/${fixture.reservation.id}/stays/${stay.id}/manual-cards`,{expectedVersion:fixture.reservation.version,expectedStayVersion:stay.version,cards:[{printedCardNumber:syntheticPrintedCardNumber(info,82),issueKind:'NEW',validFrom:`${businessDate()}T00:00:00+08:00`,validUntil:originalUntil,confirmedPrepared:true,replacesCardId:null}],occurrence:{kind:'NOW'}});
  await page.reload();await page.getByTestId(`stay-${stay.id}`).getByRole('button',{name:'办理入住',exact:true}).click();await page.getByRole('button',{name:'确认办理入住',exact:true}).click();await expect(page.getByTestId(`stay-${stay.id}`)).toContainText('在住');await page.getByTestId(`stay-${stay.id}`).getByRole('button',{name:'续住',exact:true}).click();await page.getByLabel('新的离开日期',{exact:true}).fill(businessDate(5));await page.getByLabel('办理原因',{exact:true}).fill('合成人工续住后真实制卡');await page.getByRole('button',{name:'核查续住',exact:true}).click();await page.getByRole('button',{name:'确认续住',exact:true}).click();
  const reminder=page.getByTestId('renewed-card-reminder');await expect(reminder).toContainText('不会自动延长实体卡有效期');await expect(reminder).toContainText(businessDate(5));await reminder.getByRole('button',{name:'登记续住后已重新制的卡',exact:true}).click();
  await page.getByLabel('卡面印刷号码',{exact:true}).fill(syntheticPrintedCardNumber(info,83));await page.getByLabel('制卡方式（按实际操作）').selectOption('COPY');await page.getByLabel('有效期开始（北京时间）',{exact:true}).fill(`${businessDate()}T00:00`);await page.getByLabel('有效期结束（北京时间）',{exact:true}).fill(`${businessDate(5)}T12:00`);await page.getByLabel('已在必达软件完成制卡并核对有效期',{exact:true}).check();await page.getByRole('button',{name:'确认登记已制卡',exact:true}).click();await expect(page.getByTestId(`stay-${stay.id}`)).toContainText('NO.'+syntheticPrintedCardNumber(info,83));
  const cards=KeyCardsResponseSchema.parse(await(await page.request.get('/api/key-cards?stayId='+stay.id)).json()).cards;expect(cards).toHaveLength(2);expect(cards.find(c=>c.printedCardNumber==='NO.'+syntheticPrintedCardNumber(info,82))?.validUntil).toBe(new Date(originalUntil).toISOString());expect(cards.find(c=>c.printedCardNumber==='NO.'+syntheticPrintedCardNumber(info,83))?.validUntil).toBe(new Date(`${businessDate(5)}T12:00:00+08:00`).toISOString());
});
