import { shot, takingShots, testWithShots } from './helpers/shots.js';
import { expectSignedIn, logout, accountMenu } from './helpers/session.js';
import { syntheticPrintedCardNumber } from './card-fixtures';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
    ApprovalsResponseSchema,
    ApprovalMappingsResponseSchema,
    ApprovalResponseSchema,
    ApprovalBackfillResponseSchema,
    ReservationResponseSchema,
    SessionResponseSchema,
    BuildingResponseSchema,
    FloorResponseSchema,
    RoomTypeResponseSchema,
    RoomResponseSchema,
    NotificationsResponseSchema,
    NotificationSettingsResponseSchema,
} from '@hms/contracts';

async function login(page: Page, name = '合成管理员') {
    await page.goto('/login');
    await page.getByLabel('合成身份', { exact: true }).selectOption({ label: name });
    await page.getByRole('button', { name: '使用合成身份进入', exact: true }).click();
    await expectSignedIn(page);
}
function day(offset = 0) {
    return new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
}
async function write(page: Page, path: string, data: object, method: 'POST' | 'PUT' = 'POST') {
    const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
    const response = await page.request.fetch(`/api${path}`, {
        method,
        data,
        headers: {
            origin: 'http://127.0.0.1:5173',
            'x-csrf-token': session.csrfToken,
            'idempotency-key': crypto.randomUUID(),
        },
    });
    const body: unknown = await response.json();
    const code = body && typeof body === 'object' && 'code' in body ? String(body.code) : '';
    expect(response.ok(), `${method} ${path} ${response.status()} ${code}`).toBe(true);
    return body;
}
async function fixtureApproval(page: Page, info: TestInfo, kind: string) {
    const reference = `synthetic-e2e-${takingShots() ? 'chromium' : info.project.name}-${kind}`;
    const data = ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?limit=100')).json());
    const selected = data.approvals.filter((row) => row.instanceReference === reference);
    expect(selected, reference).toHaveLength(1);
    return selected[0]!;
}
async function fixtureNotification(page: Page, info: TestInfo, state: string) {
    const reference = `synthetic-e2e-${info.project.name}-${state.toLowerCase()}`;
    const data = NotificationsResponseSchema.parse(
        await (await page.request.get(`/api/notifications?limit=100&state=${state}`)).json(),
    );
    const selected = data.notifications.find((row) => row.businessReference === reference);
    expect(selected, reference).toBeDefined();
    return selected!;
}
async function newRoom(page: Page) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const building = BuildingResponseSchema.parse(
        await write(page, '/buildings', { name: `合成无登记${suffix}`, keyMode: 'MANUAL' }),
    ).building;
    const floor = FloorResponseSchema.parse(
        await write(page, '/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 }),
    ).floor;
    const roomType = RoomTypeResponseSchema.parse(
        await write(page, '/room-types', {
            name: `合成无登记型${suffix}`,
            defaultBedCount: 2,
            genderPolicy: 'ANY',
            referencePriceCents: null,
        }),
    ).roomType;
    const archived = RoomResponseSchema.parse(
        await write(page, '/rooms', {
            buildingId: building.id,
            floorId: floor.id,
            roomTypeId: roomType.id,
            kind: 'GUEST',
            number: '合成预约房',
            bedCount: 2,
            genderPolicyOverride: null,
            lockCode: null,
            tags: [],
            position: null,
        }),
    ).room;
    await write(page, `/rooms/${archived.id}/archive`, { expectedVersion: archived.version });
    const room = RoomResponseSchema.parse(
        await write(page, '/rooms', {
            buildingId: building.id,
            floorId: floor.id,
            roomTypeId: roomType.id,
            kind: 'GUEST',
            number: '合成预约房',
            bedCount: 2,
            genderPolicyOverride: null,
            lockCode: null,
            tags: [],
            position: null,
        }),
    ).room;
    return { room, archivedId: archived.id };
}

test('IAM-01 IAM-02 IAM-05：合成钉钉H5与PC入口均不访问真实域名，无岗位只见待确认', async ({ page }) => {
    const external: string[] = [];
    await page.route('https://**', async (route) => {
        external.push(new URL(route.request().url()).hostname);
        await route.abort();
    });
    await page.goto('/login');
    await page.getByRole('button', { name: '钉钉内登录', exact: true }).click();
    await page.getByLabel('钉钉合成身份', { exact: true }).selectOption({ label: '合成待授权' });
    await page.getByRole('button', { name: '使用合成钉钉身份登录', exact: true }).click();
    await expect(page.getByRole('heading', { name: '岗位待确认', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '住宿审批', exact: true })).toHaveCount(0);
    await logout(page);
    await page.getByRole('button', { name: '电脑钉钉扫码登录', exact: true }).click();
    await page.getByLabel('钉钉合成身份', { exact: true }).selectOption({ label: '合成前台' });
    await page.getByRole('button', { name: '使用合成钉钉身份登录', exact: true }).click();
    await page.getByRole('navigation', { name: '工作导航', exact: true }).getByRole('button', { name: '更多', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '更多导航', exact: true }).getByRole('link', { name: '住宿审批', exact: true })).toBeVisible();
    expect(external).toEqual([]);
    const stored = await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    );
    expect(stored).not.toMatch(/csrf|token|synthetic-code|合成前台/);
});

test('IAM-01：钉钉交换响应丢失只核对会话，不重发授权码', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: '电脑钉钉扫码登录', exact: true }).click();
    let exchanges = 0;
    await page.route(
        '**/api/auth/dingtalk/exchange',
        async (route) => {
            exchanges++;
            await route.fetch();
            await route.abort('connectionfailed');
        },
        { times: 1 },
    );
    await page.getByRole('button', { name: '使用合成钉钉身份登录', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.getByRole('button', { name: '核对当前登录会话', exact: true }).click();
    await expectSignedIn(page);
    expect(exchanges).toBe(1);
});

test('IAM-02：退出后迟到的真实会话响应不能恢复登录或权限', async ({ page }) => {
    await login(page);
    await page.goto('/my');
    await expect(page.getByRole('button', { name: '刷新岗位', exact: true })).toBeVisible();
    let captured!: () => void;
    let release!: () => void;
    const received = new Promise<void>((resolve) => {
        captured = resolve;
    });
    const released = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(
        '**/api/session',
        async (route) => {
            const response = await route.fetch();
            captured();
            await released;
            await route.fulfill({ response });
        },
        { times: 1 },
    );
    try {
        await page.getByRole('button', { name: '刷新岗位', exact: true }).click();
        await received;
        await logout(page);
        await expect(page).toHaveURL(/\/login$/);
        const lateResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/session');
        release();
        await lateResponse;
        await expect(page.getByRole('button', { name: '使用合成身份进入', exact: true })).toBeVisible();
        await expect(accountMenu(page)).toHaveCount(0);
        await expect(page.getByRole('link', { name: '住宿审批', exact: true })).toHaveCount(0);
    } finally {
        release();
        await page.unrouteAll({ behavior: 'wait' });
    }
});

test('IAM-01：无效与重复回调被拒绝并清除地址栏授权码', async ({ page }) => {
    await page.goto(
        '/auth/dingtalk/callback?authCode=synthetic-sensitive-code&authCode=duplicate&state=synthetic-state',
    );
    await expect(page.getByRole('alert')).toContainText('重新发起钉钉登录');
    await expect(page).toHaveURL(/\/auth\/dingtalk\/callback$/);
    expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain(
        'synthetic-sensitive-code',
    );
});

test('RES-01 KEY-03 KEY-09：360px无登记按房、男女性别用途、人工卡入住与待收回', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page);
    const { room, archivedId } = await newRoom(page);
    await page.goto('/reservations');
    await page.getByRole('button', { name: '无登记按房预订', exact: true }).click();
    await expect(page.getByRole('heading', { name: '无登记按房预订', exact: true })).toBeVisible();
    await expect(page.getByLabel('联系人', { exact: true })).toHaveCount(0);
    await page.getByLabel('计划到达', { exact: true }).fill(day());
    await page.getByLabel('计划离开', { exact: true }).fill(day(2));
    await page.getByRole('button', { name: '保存按房草稿', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('草稿已保存');
    await page.getByRole('button', { name: '建立按房订单', exact: true }).click();
    await expect(page.getByRole('heading', { name: '预订详情', exact: true })).toBeVisible();
    const id = page.url().split('/').at(-1)!;
    await expect(page.getByTestId('reservation-summary')).toContainText('实际在住人数未登记');
    await page.getByRole('button', { name: '安排预约房间', exact: true }).click();
    await page.getByRole('button', { name: '增加一间房', exact: true }).click();
    await page.getByLabel('第 1 间房', { exact: true }).selectOption(room.id);
    await expect(page.getByLabel('第 1 间房', { exact: true }).locator(`option[value="${archivedId}"]`)).toHaveCount(0);
    await page.getByRole('button', { name: '核查按房方案', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('男女用途');
    await page.getByLabel('第 1 间用途', { exact: true }).selectOption('MALE');
    await page.getByRole('button', { name: '核查按房方案', exact: true }).click();
    await expect(page.getByTestId('unregistered-preview')).toContainText('可以确认');
    await page.getByRole('button', { name: '确认按房分配', exact: true }).click();
    await expect(page.locator('[data-testid^="stay-"]').filter({ hasText: '待入住' }).first()).toBeVisible();
    const allocated = ReservationResponseSchema.parse(
        await (await page.request.get(`/api/reservations/${id}`)).json(),
    ).reservation;
    expect(allocated.members).toEqual([]);
    expect(allocated.team).toBeNull();
    const stay = allocated.stays.find((item) => item.status === 'RESERVED')!;
    expect(stay.memberIds).toEqual([]);
    expect(stay.heldBedIds).toHaveLength(2);
    const card = page.getByTestId(`stay-${stay.id}`);
    await card.getByRole('button', { name: '登记人工房卡', exact: true }).click();
    await page.getByLabel('卡面印刷号码', { exact: true }).fill(syntheticPrintedCardNumber(test.info(),101));
    await page.getByLabel('有效期开始（北京时间）', { exact: true }).fill(`${day()}T00:00`);
    await page.getByLabel('有效期结束（北京时间）', { exact: true }).fill(`${day(2)}T12:00`);
    await page.getByLabel('已在必达软件完成制卡并核对有效期').check();
    await page.getByRole('button', { name: '确认登记已制卡', exact: true }).click();
    await card.getByRole('button', { name: '办理入住', exact: true }).click();
    await page.getByRole('button', { name: '确认办理入住', exact: true }).click();
    await expect(card).toContainText('在住人数未登记');
    await card.getByRole('button', { name: '办理退房', exact: true }).click();
    await page.getByRole('button', { name: '确认办理退房', exact: true }).click();
    await expect(page.getByTestId('stay-operation-result')).toContainText('原卡待收回');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('RES-01 RES-06：按房建单丢响应后用原UUID找回，不产生访客和第二张订单', async ({ page }) => {
    await login(page);
    await page.goto('/reservations');
    await page.getByRole('button', { name: '无登记按房预订', exact: true }).click();
    await page.getByLabel('计划到达').fill('2028-09-01');
    await page.getByLabel('计划离开').fill('2028-09-03');
    await page.getByRole('button', { name: '保存按房草稿', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('草稿已保存');
    let original = '';
    await page.route(
        '**/api/reservations',
        async (route) => {
            if (route.request().method() !== 'POST') {
                await route.continue();
                return;
            }
            const result = await route.fetch();
            original = ReservationResponseSchema.parse(await result.json()).reservation.id;
            await route.abort('connectionfailed');
        },
        { times: 1 },
    );
    await page.getByRole('button', { name: '建立按房订单', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/reservations/${original}$`));
    const result = ReservationResponseSchema.parse(
        await (await page.request.get(`/api/reservations/${original}`)).json(),
    ).reservation;
    expect(result.members).toEqual([]);
    expect(result.mode).toBe('ROOM_BLOCK');
});

test('APR-02 APR-04 APR-05：第二行缺性别，安全修正可选证件，保存丢响应后刷新核对', async ({ page }, info) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page, '合成前台');
    const inbox = await fixtureApproval(page, info, 'missing-gender');
    await page.goto(`/approvals/${inbox.id}`);
    await expect(page.getByText('原第 2 行 ·', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('请补全此行性别', { exact: false }).first()).toBeVisible();
    await page.getByRole('button', { name: '建立修正草稿', exact: true }).click();
    await expect(page.getByTestId('approval-row-2')).toBeVisible();
    await page.getByLabel('第 2 行性别', { exact: true }).selectOption('MALE');
    await page.getByLabel('第 1 行证件处理', { exact: true }).selectOption('SET');
    await page.getByLabel('第 1 行证件类型', { exact: true }).selectOption('PASSPORT');
    await page.getByLabel('第 1 行证件号码', { exact: true }).fill(`SYNTHM6${info.project.name.toUpperCase()}01`);
    await page.route(
        '**/api/approval-correction-drafts/*',
        async (route) => {
            if (route.request().method() !== 'PUT') {
                await route.continue();
                return;
            }
            await route.fetch();
            await route.abort('connectionfailed');
        },
        { times: 1 },
    );
    await page.getByRole('button', { name: '保存审批修正', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(
        /SYNTHM6|PASSPORT/,
    );
    await page.reload();
    await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page.getByLabel('第 1 行证件号码', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '带入登记' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('APR-04：重复证件逐行阻止，确认移除后保留其余原行号', async ({ page }, info) => {
    await login(page, '合成前台');
    const inbox = await fixtureApproval(page, info, 'duplicate-identity');
    await page.goto(`/approvals/${inbox.id}`);
    await expect(page.getByText('此证件在审批名单中重复，请核对或移除重复行。').first()).toBeVisible();
    await page.getByRole('button', { name: '建立修正草稿', exact: true }).click();
    await page.getByRole('button', { name: '移除原第 2 行', exact: true }).click();
    await expect(page.getByTestId('approval-row-2')).toBeVisible();
    await page.getByRole('button', { name: '保留这一行', exact: true }).click();
    await expect(page.getByTestId('approval-row-2')).toBeVisible();
    await page.getByRole('button', { name: '移除原第 2 行', exact: true }).click();
    await page.getByRole('button', { name: '确认移除原第 2 行', exact: true }).click();
    await expect(page.getByTestId('approval-row-2')).toHaveCount(0);
    await expect(page.getByTestId('approval-row-1')).toBeVisible();
    await expect(page.getByTestId('approval-row-3')).toBeVisible();
    await page.getByRole('button', { name: '保存审批修正', exact: true }).click();
    await expect(page.getByText('修正草稿已保护保存。')).toBeVisible();
    await expect(page.getByRole('button', { name: '确认生成订单', exact: true })).toHaveCount(0);
});

testWithShots('LED-08：审批带入登记，前台修改后首页显示关联批次', async ({ page }, info) => {
    test.setTimeout(60_000);
    await login(page, '合成前台');
    const inbox = await fixtureApproval(page, info, 'shortage');
    await page.goto(`/approvals/${inbox.id}`);
    await expect(page.getByText('已登记 0 人 / 共 6 人，剩余 6 人')).toBeVisible();
    await expect(page.getByRole('link', { name: /^打开已有订单/ })).toHaveCount(0);
    await shot(page, 'approval-detail.png');
    await page.getByLabel('结单备注（选填）').fill('其余人员不来了');
    await page.getByRole('button', { name: '登记完毕', exact: true }).click();
    await expect(page.getByRole('button', { name: '撤销结单' })).toBeVisible();
    await page.reload();
    await expect(page.getByText('已登记完毕，其余人员不再登记。')).toBeVisible();
    await expect(page.getByRole('button', { name: '带入登记', exact: true })).toBeDisabled();
    await shot(page, 'approval-closed.png');
    await page.getByRole('button', { name: '撤销结单' }).click();
    await expect(page.getByRole('button', { name: '带入登记', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '带入登记', exact: true }).click();
    const form = page.getByRole('dialog', { name: '登记房卡', exact: true });
    await expect(form.getByLabel('领卡人')).toHaveValue('合成代提人');
    await expect(form.getByLabel('用途')).toHaveValue('GUEST');
    await expect(form.getByText('带入时已登记 0 人 / 共 6 人，剩余 6 人')).toBeVisible();
    await expect(form.getByLabel('人数')).toHaveValue('6');
    await expect(form.getByLabel('到达日期')).toHaveValue('2099-11-01');
    await expect(form.getByLabel('离开日期')).toHaveValue('2099-11-03');
    await expect(form.getByLabel('到期日')).toHaveValue('2099-11-02');
    await expect(form.getByLabel('团队或部门')).toHaveValue('合成客堂');
    await expect(form.getByLabel('备注')).toHaveValue('审批编号：' + inbox.instanceReference);
    const name = '合成登记' + info.project.name;
    await form.getByLabel('领卡人').fill(name);
    await shot(page, 'approval-registration.png');
    await form.getByRole('button', { name: '保存登记' }).click();
    await expect(page.getByTestId('card-ledger').getByText(name, { exact: true })).toBeVisible();
    await shot(page, 'approval-batch.png');
    await page.getByTestId('card-ledger').getByRole('link', { name: '返回原审批', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/approvals/${inbox.id}$`, 'u'));
    await expect(page.getByText('已登记 6 人 / 共 6 人，剩余 0 人')).toBeVisible();
    const approval = ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval;
    const batchId = approval.batches?.find(batch => batch.recipientName === name)?.id;
    expect(batchId).toBeDefined();
    const batchRead = page.waitForResponse(response => {
        const url = new URL(response.url());
        return response.request().method() === 'GET' && url.pathname === '/api/card-batches'
            && url.searchParams.get('batchId') === batchId;
    });
    await page.getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: '查看批次', exact: true }).click();
    expect((await batchRead).ok()).toBe(true);
    const preview = page.getByRole('dialog', { name: '批次详情（只读）', exact: true });
    const previewBody = preview.getByTestId('card-batch-preview');
    await expect(previewBody).toContainText(name);
    await expect(preview.getByRole('button', { name: /收回|移除|添加房间/ })).toHaveCount(0);
    await expect(preview).toBeInViewport({ ratio: 1 });
    await expect.poll(() => preview.evaluate(drawer => {
        const overlay = drawer.closest('.el-overlay') ?? drawer;
        return overlay.getAnimations({ subtree: true })
            .every(animation => !animation.pending && (animation.playState === 'idle' || animation.playState === 'finished'));
    })).toBe(true);
    await expect(previewBody).toBeInViewport();
    await shot(page, 'approval-batch-preview.png');
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await page.getByRole('link', { name: '审批列表', exact: true }).click();
    const approvalRow = page.locator('[data-approval-id="' + inbox.id + '"]');
    await expect(approvalRow).toContainText('已办 6 人 · 剩余 0 人');
    await shot(page, 'approval-list-progress.png');
    await approvalRow.getByRole('button', { name: '再登记一批' }).click();
    await expect(form.getByLabel('人数')).toHaveValue('');
    await expect(form.getByText('带入时已登记 6 人 / 共 6 人，剩余 0 人')).toBeVisible();
    await page.route('**/api/session', async route => {
        const response = await route.fetch();
        const session = SessionResponseSchema.parse(await response.json());
        const capabilities = session.capabilities.filter(capability => capability !== 'reservations.manage' && capability !== 'approvals.manage');
        await route.fulfill({ response, json: { ...session, capabilities } });
    });
    await page.goto(`/approvals/${inbox.id}`);
    await expect(page.getByText('已登记 6 人 / 共 6 人，剩余 0 人')).toBeVisible();
    await expect(page.getByRole('button', { name: '再登记一批', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '登记完毕', exact: true })).toHaveCount(0);
    await page.getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: '查看批次', exact: true }).click();
    await expect(preview.getByTestId('card-batch-preview')).toContainText(name);
});

test('APR-04 PPL-03：只标记第三位黑名单，不使其他访客名单失效', async ({ page }, info) => {
    await login(page, '合成前台');
    const inbox = await fixtureApproval(page, info, 'blacklist');
    await page.goto(`/approvals/${inbox.id}`);
    await page.getByRole('link', { name: /^打开已有订单/ }).click();
    const thirdName = `合成${info.project.name}blacklist访客3`;
    const rows = page.getByTestId('reservation-members').locator('tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: `合成${info.project.name}blacklist访客3` })).toHaveClass(/member-flagged/);
    await expect(rows.filter({ hasText: `合成${info.project.name}blacklist访客1` })).not.toHaveClass(/member-flagged/);
    await expect(rows.filter({ hasText: `合成${info.project.name}blacklist访客2` })).not.toHaveClass(/member-flagged/);
    await expect(page.getByLabel(/放行理由/)).toHaveCount(1);
    const thirdReason = page.getByLabel(`${thirdName}放行理由`, { exact: true });
    const thirdClearance = page.getByRole('button', { name: `为${thirdName}附理由放行`, exact: true });
    await expect(thirdReason).toBeVisible();
    await expect(thirdReason).toHaveValue('');
    await expect(page.getByText('疑似命中核对理由', { exact: true })).toBeVisible();
    await expect(thirdClearance).toBeDisabled();
    await thirdReason.fill('   ');
    await expect(thirdClearance).toBeDisabled();
    await thirdReason.fill('');
    for (const number of [1, 2]) {
        await expect(page.getByLabel(`合成${info.project.name}blacklist访客${number}放行理由`, { exact: true })).toHaveCount(0);
    }
    const reservationId = page.url().split('/').at(-1)!;
    const reservation = ReservationResponseSchema.parse(
        await (await page.request.get(`/api/reservations/${reservationId}`)).json(),
    ).reservation;
    const third = reservation.members.find((member) => member.name === thirdName)!;
    expect(third).toBeDefined();
    expect(third.blacklistMatches.map((match) => match.kind)).toEqual(['POSSIBLE']);
    expect(third.blacklistMatchCount).toBe(1);
    expect(third.blacklistMatchesComplete).toBe(true);
    expect(third.blacklistClearanceRequirement).toBe('STAFF');
    expect(third.blacklistCleared).toBe(false);
    const otherMembers = reservation.members.filter((member) => member.id !== third.id);
    expect(otherMembers).toHaveLength(2);
    for (const member of otherMembers) expect(member.blacklistMatches).toHaveLength(0);
    await page.getByRole('button', { name: '安排房间', exact: true }).click();
    await page.getByRole('button', { name: '清空选择', exact: true }).click();
    for (const member of otherMembers) {
        await page
            .getByRole('checkbox', {
                name: `${member.name} · ${member.gender === 'MALE' ? '男众' : '女众'}`,
                exact: true,
            })
            .check();
    }
    await page.getByRole('button', { name: '每人一间', exact: true }).click();
    await page.getByRole('button', { name: '核查分房方案', exact: true }).click();
    await expect(page.getByTestId('allocation-preview')).toContainText('可以确认');
    await page.getByRole('button', { name: '确认分房', exact: true }).click();
    await expect(page.getByTestId('reservation-summary')).toContainText('待分房 1 人');
    await expect(
        page
            .getByTestId('reservation-members')
            .locator('tbody tr')
            .filter({ hasText: thirdName }),
    ).toHaveClass(/member-flagged/);
    await expect(thirdReason).toHaveValue('');
    await expect(thirdClearance).toBeDisabled();
    const allocated = ReservationResponseSchema.parse(
        await (await page.request.get(`/api/reservations/${reservationId}`)).json(),
    ).reservation;
    expect(allocated.members).toHaveLength(3);
    expect(allocated.unassignedMemberIds).toEqual([third.id]);
    expect(allocated.stays.flatMap((stay) => stay.memberIds).sort()).toEqual(otherMembers.map((member) => member.id).sort());
    const remaining = allocated.members.find((member) => member.id === third.id)!;
    expect(remaining.blacklistCleared).toBe(false);
    expect(remaining.blacklistMatches.map((match) => match.kind)).toEqual(['POSSIBLE']);
});

test('APR-01 APR-07：重复事件只见一条，来源撤销仍链接原订单且不自动释放', async ({ page }, info) => {
    await login(page, '合成前台');
    const duplicate = await fixtureApproval(page, info, 'duplicate');
    expect(duplicate.reservation).toBeNull();
    const revoked = await fixtureApproval(page, info, 'revoked');
    expect(revoked.reservation).not.toBeNull();
    await page.goto(`/approvals/${revoked.id}`);
    await expect(page.getByText('来源 已撤销', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: '带入登记' })).toBeDisabled();
    await expect(page.getByRole('link', { name: /^打开已有订单/ })).toHaveAttribute(
        'href',
        `/reservations/${revoked.reservation?.id}`,
    );
    const order = ReservationResponseSchema.parse(
        await (await page.request.get(`/api/reservations/${revoked.reservation?.id}`)).json(),
    ).reservation;
    expect(order.status).toBe('ACTIVE');
    await page.getByRole('link', { name: /^打开已有订单/ }).click();
    await expect(page.getByTestId('reservation-approval')).toContainText('来源审批已撤销或终止');
    const reread = ApprovalResponseSchema.parse(
        await (await page.request.get(`/api/approvals/${duplicate.id}`)).json(),
    ).approval;
    expect(reread.reservation).toBeNull();
});

test('NTF-02：未知与已确认送达不普通重发，失败明确仅重试失败接收人', async ({ page }, info) => {
    await login(page);
    const unknown = await fixtureNotification(page, info, 'UNKNOWN');
    const failed = await fixtureNotification(page, info, 'FAILED');
    const sent = await fixtureNotification(page, info, 'SENT');
    const skipped = await fixtureNotification(page, info, 'SKIPPED');
    await page.goto('/notifications');
    for (const item of [unknown, sent, skipped]) {
        await page.getByLabel('通知状态', { exact: true }).selectOption(item.state);
        const card = page.locator(`[data-notification-id="${item.id}"]`);
        await card.getByRole('button', { name: '查看投递记录', exact: true }).click();
        await expect(page.getByTestId('notification-detail')).toBeVisible();
        if (item.state === 'UNKNOWN') {
            await expect(page.getByTestId('notification-detail')).toContainText(
                '平台尚未确认投递结果，请查询原投递结果，避免重复通知。',
            );
            await expect(page.getByTestId('notification-detail')).not.toContainText('NOTIFICATION_OUTCOME_UNKNOWN');
        }
        if (item.state === 'UNKNOWN' || item.state === 'SENT') {
            const recipients = page.getByTestId('notification-recipients');
            await expect(recipients).toContainText('合成前台');
            await expect(recipients).toContainText(item.state === 'SENT' ? '已确认送达' : '结果未知，需核对');
        }
        await expect(page.getByRole('button', { name: '重试明确失败的接收人', exact: true })).toHaveCount(0);
    }
    await page.getByLabel('通知状态', { exact: true }).selectOption('FAILED');
    await page
        .locator(`[data-notification-id="${failed.id}"]`)
        .getByRole('button', { name: '查看投递记录', exact: true })
        .click();
    await expect(page.getByTestId('notification-recipients')).toContainText('合成前台');
    await expect(page.getByTestId('notification-recipients')).toContainText('投递明确失败');
    await expect(page.getByRole('button', { name: '重试明确失败的接收人', exact: true })).toBeVisible();
    await page.route(
        `**/api/notifications/${failed.id}/retry`,
        async (route) => {
            await route.fetch();
            await route.abort('connectionfailed');
        },
        { times: 1 },
    );
    await page.getByRole('button', { name: '重试明确失败的接收人', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.reload();
    await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('重试请求已接收');
});

test('NTF-01 NTF-03 IAM-02：模板合成预览不发送，非法敏感变量拒绝，管理员与前台权限分开', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page);
    await page.goto('/notification-settings');
    await expect(page.getByLabel('合成管理员（无前台岗位）', { exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '入住', exact: true }).click();
    await page
        .getByLabel('通知模板内容', { exact: true })
        .fill('订单 {{reservationReference}} · 房间 {{roomNumber}} · {{maskedPhone}}');
    await page.getByRole('button', { name: '使用合成资料预览', exact: true }).click();
    await expect(page.getByTestId('notification-preview')).toContainText('未发送');
    await page.getByLabel('通知模板内容', { exact: true }).fill('{{documentNumber}}');
    await page.getByRole('button', { name: '保存通知模板', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('安全变量');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await logout(page);
    await login(page, '合成前台');
    await page.goto('/notifications');
    await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面', exact: true })).toBeVisible();
    await page.goto('/approval-settings');
    await expect(page.getByRole('heading', { name: '当前岗位无权查看此页面', exact: true })).toBeVisible();
});

for (const kind of ['unknown', 'disabled'] as const) {
    test(`APR-01 APR-04 APR-05 APR-08 IDC-04 NTF-01：${kind === 'unknown' ? '未配置' : '停用'}模板默认隐藏，启用后真实补拉保留原记录且不建单`, async ({ page }, info) => {
        await page.setViewportSize({ width: 360, height: 780 });
        await login(page);
        const reference = `synthetic-e2e-${info.project.name}-template-${kind}`;
        const templateId = `synthetic-template-filter-${info.project.name}-${kind}`;
        const privateTitle = `synthetic-r2-private-title-${info.project.name}-${kind}`;
        const privateForm = `synthetic-r2-private-form-${info.project.name}-${kind}`;
        const applicant = `合成未启用模板申请人${info.project.name}${kind}`;
        const guest = `合成${info.project.name}${kind}待配置访客`;
        const ignored = ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?state=IGNORED&limit=100')).json());
        const matches = ignored.approvals.filter((row) => row.instanceReference === reference);
        expect(matches).toHaveLength(1);
        const inbox = matches[0]!;
        expect(inbox).toMatchObject({ templateId, processingState: 'IGNORED', needsAttention: false, reservation: null, issueCounts: { blocking: 0, warning: 0 } });
        const detail = ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval;
        expect(detail).toMatchObject({ id: inbox.id, processingState: 'IGNORED', parsed: null, rows: [], issues: [] });
        expect(JSON.stringify(detail)).not.toMatch(new RegExp([privateTitle, privateForm, applicant, guest].join('|')));

        const defaultResponse = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return url.pathname === '/api/approvals' && response.request().method() === 'GET'
                && url.searchParams.get('limit') === '50' && !url.searchParams.has('state')
                && !url.searchParams.has('needsAttention') && !url.searchParams.has('cursor');
        });
        await page.goto('/approvals');
        const defaultPageResponse = await defaultResponse;
        expect(defaultPageResponse.status()).toBe(200);
        const defaultRows = ApprovalsResponseSchema.parse(await defaultPageResponse.json()).approvals;
        expect(defaultRows.some((item) => item.instanceReference === reference)).toBe(false);
        expect(defaultRows.every((item) => item.processingState !== 'IGNORED')).toBe(true);
        await expect(page.getByRole('combobox', { name: '处理状态', exact: true })).toBeVisible();
        await expect(page.locator('.approval-filters').getByText('全部未忽略', { exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: reference, exact: true })).toHaveCount(0);
        const processingState = page.getByRole('combobox', { name: '处理状态', exact: true });
        await processingState.focus();
        await processingState.press('ArrowDown');
        await page.getByRole('option', { name: '已忽略', exact: true }).click();
        const row = page.locator(`[data-approval-id="${inbox.id}"]`);
        await expect(row).toContainText('已忽略');
        await expect(row).toContainText('需核对 0 项 · 提醒 0 项');
        await expect(row).not.toContainText('待处理提醒');
        await expect(row.getByRole('link', { name: /^打开已有订单/ })).toHaveCount(0);
        await row.getByRole('link', { name: reference, exact: true }).click();
        await expect(page.getByRole('heading', { name: '审批详情', exact: true })).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
        for (const sensitive of [privateTitle, privateForm, applicant, guest]) await expect(page.getByText(sensitive, { exact: false })).toHaveCount(0);
        await expect(page.locator('[data-testid^="approval-row-"]')).toHaveCount(0);

        await page.goto('/approval-settings');
        if (kind === 'unknown') {
            await page.getByRole('button', { name: '新增审批模板映射', exact: true }).click();
            await page.getByLabel('审批模板编号', { exact: true }).fill(templateId);
            for (const [label, key] of [['住宿日期区间', 'synthetic-r2-stay-range'], ['住宿人员表', 'people'], ['姓名', 'name'], ['性别', 'gender']] as const) {
                await page.getByLabel(`${label}定位方式`, { exact: true }).selectOption('key');
                await page.getByLabel(`${label}映射`, { exact: true }).fill(key);
            }
            await page.getByLabel('证件（可不映射）映射', { exact: true }).fill('');
            await page.getByLabel('电话（可不映射）映射', { exact: true }).fill('');
        } else {
            await page.getByRole('button', { name: `${templateId} · v1`, exact: true }).click();
            await expect(page.getByLabel('启用此住宿审批', { exact: true })).not.toBeChecked();
            await page.getByLabel('启用此住宿审批', { exact: true }).check();
        }
        await page.getByRole('button', { name: '保存字段映射', exact: true }).click();
        await expect(page.getByRole('status')).toContainText('字段映射已保存');
        const month = info.project.name === 'chromium' ? (kind === 'unknown' ? '01' : '02') : (kind === 'unknown' ? '07' : '08');
        for (let pass = 0; pass < 2; pass++) {
            await page.getByLabel('补漏开始时间', { exact: true }).fill(`2021-${month}-14T00:00`);
            await page.getByLabel('补漏结束时间', { exact: true }).fill(`2021-${month}-17T00:00`);
            const responsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/approval-backfills' && response.request().method() === 'POST');
            await page.getByRole('button', { name: '发起补漏', exact: true }).click();
            const response = await responsePromise;
            expect(response.status()).toBe(202);
            const backfill = ApprovalBackfillResponseSchema.parse(await response.json()).backfill;
            await expect(page.getByRole('status')).toContainText('补漏任务已接收');
            await expect.poll(async () => ApprovalBackfillResponseSchema.parse(await (await page.request.get(`/api/approval-backfills/${backfill.id}`)).json()).backfill.state).toBe('COMPLETED');
            await page.getByRole('button', { name: '查询补漏进度', exact: true }).click();
            await expect(page.getByText('补漏状态：已完成', { exact: true })).toBeVisible();
            await expect(page.getByText('已扫描 1 条 · 接收 1 条', { exact: true })).toBeVisible();
            await expect.poll(async () => ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval.processingState).toBe('NEEDS_ACTION');
            const recovered = ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval;
            expect(recovered.id).toBe(inbox.id);
            expect(recovered.instanceReference).toBe(reference);
            expect(recovered.reservation).toBeNull();
            expect(recovered.rows.map((item) => item.name)).toEqual([guest]);
            expect(recovered.parsed?.during).toEqual({ from: '2099-12-10', to: '2099-12-12' });
        }
        const visible = ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?limit=100')).json());
        expect(visible.approvals.filter((item) => item.instanceReference === reference).map((item) => item.id)).toEqual([inbox.id]);
        const remainingIgnored = ApprovalsResponseSchema.parse(await (await page.request.get('/api/approvals?state=IGNORED&limit=100')).json());
        expect(remainingIgnored.approvals.filter((item) => item.instanceReference === reference)).toEqual([]);
        await page.goto('/approvals');
        const recoveredRow = page.locator(`[data-approval-id="${inbox.id}"]`);
        await expect(recoveredRow.getByRole('button', { name: '带入登记' })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}

test('APR-05：日期区间映射默认只配置一个控件，刷新及切换独立字段保持真实保存结果', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page);
    await page.goto('/approval-settings');
    await page.getByRole('button', { name: '新增审批模板映射', exact: true }).click();
    await expect(page.getByLabel('住宿日期来源', { exact: true })).toHaveValue('DATE_RANGE');
    await expect(page.getByLabel('住宿开始日期映射', { exact: true })).toHaveCount(0);
    await expect(page.getByText('结束日期是最后住宿的一晚；离店日期为次日。时长只用于核对，不会改动日期。', { exact: true })).toBeVisible();
    const templateId = `synthetic-range-ui-${crypto.randomUUID()}`;
    await page.getByLabel('审批模板编号', { exact: true }).fill(templateId);
    await page.getByLabel('住宿日期区间定位方式', { exact: true }).selectOption('key');
    await page.getByLabel('住宿日期区间映射', { exact: true }).fill('synthetic-range-control');
    await page.getByRole('button', { name: '保存字段映射', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('字段映射已保存');
    const saved = ApprovalMappingsResponseSchema.parse(await (await page.request.get('/api/approval-mappings')).json())
        .mappings.find((item) => item.templateId === templateId);
    expect(saved?.fields).toEqual({ dateRange: { key: 'synthetic-range-control' }, table: { label: '住宿人员信息' } });
    await page.reload();
    await page.getByRole('button', { name: `${templateId} · v1`, exact: true }).click();
    await expect(page.getByLabel('住宿日期来源', { exact: true })).toHaveValue('DATE_RANGE');
    await expect(page.getByLabel('住宿日期区间映射', { exact: true })).toHaveValue('synthetic-range-control');
    await page.getByLabel('住宿日期来源', { exact: true }).selectOption('SEPARATE');
    await expect(page.getByLabel('住宿日期区间映射', { exact: true })).toHaveCount(0);
    await page.getByLabel('住宿开始日期映射', { exact: true }).fill('合成开始');
    await page.getByLabel('最后住宿的一晚映射', { exact: true }).fill('合成末晚');
    await page.getByLabel('审批住宿时长（可不映射）映射', { exact: true }).fill('');
    await page.getByRole('button', { name: '保存字段映射', exact: true }).click();
    await expect(page.getByRole('button', { name: `${templateId} · v2`, exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: `${templateId} · v2`, exact: true }).click();
    await expect(page.getByLabel('住宿日期来源', { exact: true })).toHaveValue('SEPARATE');
    await expect(page.getByLabel('住宿开始日期映射', { exact: true })).toHaveValue('合成开始');
    const separate = ApprovalMappingsResponseSchema.parse(await (await page.request.get('/api/approval-mappings')).json())
        .mappings.find((item) => item.id === saved?.id);
    expect(separate?.fields).toEqual({ startDate: { label: '合成开始' }, lastNight: { label: '合成末晚' }, duration: null, table: { label: '住宿人员信息' } });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('APR-05 APR-03：日期区间控件改正映射后解析字符串时长，并保留末晚次日离店', async ({ page }, info) => {
    await login(page);
    const inbox = await fixtureApproval(page, info, 'range-config');
    expect(inbox.processingState).toBe('NEEDS_ACTION');
    expect(inbox.reservation).toBeNull();
    await page.goto('/approval-settings');
    await page.getByRole('button', { name: `${inbox.templateId} · v1`, exact: true }).click();
    await expect(page.getByLabel('住宿日期来源', { exact: true })).toHaveValue('SEPARATE');
    await page.getByLabel('住宿日期来源', { exact: true }).selectOption('DATE_RANGE');
    await page.getByLabel('住宿日期区间定位方式', { exact: true }).selectOption('key');
    await page.getByLabel('住宿日期区间映射', { exact: true }).fill('synthetic-stay-range');
    await page.getByRole('button', { name: '保存字段映射', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('字段映射已保存');
    await page.goto(`/approvals/${inbox.id}`);
    await page.getByRole('button', { name: '重新解析审批', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('操作已接收，请刷新核对处理进度。');
    await expect.poll(async () => ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval.processingState).toBe('NEEDS_ACTION');
    await page.getByRole('button', { name: '刷新审批状态', exact: true }).click();
    await expect(page.getByText('2099-12-01 到店 · 2099-12-03 离店 · 2 晚', { exact: false })).toBeVisible();
    const resolved = ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval;
    expect(resolved.processingState).toBe('NEEDS_ACTION');
    expect(resolved.parsed).toMatchObject({ during: { from: '2099-12-01', to: '2099-12-03' }, computedNights: 2, declaredDuration: 2 });
    expect(resolved.issues.filter((issue) => issue.code.startsWith('DURATION_'))).toHaveLength(0);
    expect(resolved.reservation).toBeNull();
    await expect(page.getByRole('button', { name: '带入登记' })).toBeVisible();
});

test('APR-05 APR-04：日期区间未提供时长只提醒核对，手机仍可带入登记', async ({ page }, info) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page, '合成前台');
    const inbox = await fixtureApproval(page, info, 'range-no-duration');
    await page.goto(`/approvals/${inbox.id}`);
    await expect(page.getByText('住宿时长：审批未提供住宿时长，按开始日期和最后住宿的一晚计算。', { exact: true })).toBeVisible();
    await expect(page.getByText('2099-12-01 到店 · 2099-12-03 离店 · 2 晚', { exact: false })).toBeVisible();
    const detail = ApprovalResponseSchema.parse(await (await page.request.get(`/api/approvals/${inbox.id}`)).json()).approval;
    expect(detail.processingState).toBe('NEEDS_ACTION');
    expect(detail.parsed?.declaredDuration).toBeNull();
    expect(detail.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'DURATION_MISSING', severity: 'WARNING', blocks: 'NONE' })]));
    await expect(page.getByRole('button', { name: '带入登记' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('APR-05 APR-08 RES-06：管理员新增字段映射丢响应可找回，并按区间发起补漏', async ({ page }) => {
    await login(page);
    await page.goto('/approval-settings');
    await page.getByRole('button', { name: '新增审批模板映射', exact: true }).click();
    await page.getByLabel('住宿日期来源', { exact: true }).selectOption('SEPARATE');
    const templateId = `synthetic-ui-map-${crypto.randomUUID()}`;
    await page.getByLabel('审批模板编号', { exact: true }).fill(templateId);
    await page.getByLabel('证件（可不映射）映射', { exact: true }).fill('');
    await page.getByLabel('证件（可不映射）定位方式', { exact: true }).selectOption('key');
    await page.getByLabel('证件（可不映射）映射', { exact: true }).fill('synthetic-document-column');
    await page.getByLabel('领卡人来源', { exact: true }).selectOption('ON_BEHALF_SUBJECT');
    await page.route(
        '**/api/approval-mappings/*',
        async (route) => {
            if (route.request().method() !== 'PUT') {
                await route.continue();
                return;
            }
            await route.fetch();
            await route.abort('connectionfailed');
        },
        { times: 1 },
    );
    await page.getByRole('button', { name: '保存字段映射', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.reload();
    await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page.getByLabel('审批模板编号', { exact: true })).toHaveValue(templateId);
    await expect(page.getByLabel('证件（可不映射）定位方式', { exact: true })).toHaveValue('key');
    await page.getByLabel('补漏开始时间', { exact: true }).fill(`${day(-1)}T00:00`);
    await page.getByLabel('补漏结束时间', { exact: true }).fill(`${day()}T23:59`);
    await page.getByRole('button', { name: '发起补漏', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('补漏任务已接收');
    await page.reload();
    await expect(page.getByRole('button', { name: '查询补漏进度', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '查询补漏进度', exact: true }).click();
    await expect(page.getByText('补漏状态：', { exact: false })).toBeVisible();
});

test('NTF-01 NTF-03：前台接收人与安全模板真实保存后刷新仍一致', async ({ page }) => {
    await login(page);
    await page.goto('/notification-settings');
    await page.getByLabel('合成前台', { exact: true }).check();
    await page.getByRole('button', { name: '保存通知接收人', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('接收员工已保存');
    await page.getByRole('button', { name: '入住', exact: true }).click();
    const text = '合成通知：{{reservationReference}} / {{roomNumber}} / {{status}}';
    await page.getByLabel('通知模板内容', { exact: true }).fill(text);
    await page.getByRole('button', { name: '保存通知模板', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('模板已保存');
    await page.reload();
    await expect(page.getByLabel('合成前台', { exact: true })).toBeChecked();
    await page.getByRole('button', { name: '入住', exact: true }).click();
    await expect(page.getByLabel('通知模板内容', { exact: true })).toHaveValue(text);
});

test('NTF-01 IAM-02：一位配置收件人撤岗后明确标失效，管理员可保留另一人并移除失效者', async ({ page }) => {
    const front = '00000000-0000-4000-8000-000000000002';
    const cleaner = '00000000-0000-4000-8000-000000000003';
    await page.setViewportSize({ width: 360, height: 780 });
    await login(page);
    const initial = NotificationSettingsResponseSchema.parse(
        await (await page.request.get('/api/notification-settings')).json(),
    ).settings;
    try {
        await write(page, `/staff/${cleaner}/access`, { enabled: true, roles: ['HOUSEKEEPING', 'FRONT_DESK'] }, 'PUT');
        await write(page, '/dev/dingtalk/code', { staffId: cleaner, flow: 'H5_SILENT' });
        await write(
            page,
            '/notification-settings',
            {
                expectedVersion: initial.version,
                recipientStaffIds: [front, cleaner],
            },
            'PUT',
        );
        await write(page, `/staff/${cleaner}/access`, { enabled: true, roles: ['HOUSEKEEPING'] }, 'PUT');
        await page.goto('/notification-settings');
        const warning = page.getByTestId('invalid-notification-recipients');
        await expect(warning).toContainText('有收件人已失效');
        await expect(warning).toContainText('仍合格');
        const invalid = page.getByLabel('合成保洁（无前台岗位）（通知接收资格已失效）', { exact: true });
        await expect(invalid).toBeChecked();
        await expect(invalid).toBeEnabled();
        await expect(page.getByLabel('合成前台', { exact: true })).toBeChecked();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await invalid.uncheck();
        await page.getByRole('button', { name: '保存通知接收人', exact: true }).click();
        await expect(page.getByRole('status')).toContainText('接收员工已保存');
        await expect(warning).toHaveCount(0);
        await page.reload();
        await expect(page.getByLabel('合成前台', { exact: true })).toBeChecked();
        await expect(page.getByLabel('合成保洁（无前台岗位）', { exact: true })).not.toBeChecked();
        await expect(warning).toHaveCount(0);
    } finally {
        await write(page, `/staff/${cleaner}/access`, { enabled: true, roles: ['HOUSEKEEPING'] }, 'PUT');
        const latest = NotificationSettingsResponseSchema.parse(
            await (await page.request.get('/api/notification-settings')).json(),
        ).settings;
        await write(
            page,
            '/notification-settings',
            {
                expectedVersion: latest.version,
                recipientStaffIds: initial.recipientStaffIds,
            },
            'PUT',
        );
    }
});
