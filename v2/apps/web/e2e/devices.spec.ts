import { randomBytes } from 'node:crypto';
import { expect, request as browserRequest, test, type Page } from '@playwright/test';
import {
    BuildingResponseSchema, DesksResponseSchema, DeskResponseSchema, DeviceResponseSchema,
    DevicesResponseSchema, DevicePairingsResponseSchema, CreateDevicePairingResponseSchema, SessionResponseSchema,
} from '@hms/contracts';
import { reportLogin, reportWrite } from './helpers/reports';
const frontId = '00000000-0000-4000-8000-000000000002';
const adminId = '00000000-0000-4000-8000-000000000001';
async function building(page: Page) {
    return BuildingResponseSchema.parse(await reportWrite(page, '/buildings', { name: '合成设备楼' + crypto.randomUUID().slice(0, 8), keyMode: 'MANUAL' })).building;
}
async function devicesPage(page: Page) {
    await page.goto('/devices');
    await expect(page.getByRole('heading', { name: '设备与桌位', exact: true })).toBeVisible();
}
async function bridgePair(code: string) {
    const client = await browserRequest.newContext({ baseURL: 'http://127.0.0.1:5173' });
    const clientSecret = randomBytes(32).toString('base64url');
    const response = await client.post('/api/bridge/pair', { data: { pairingCode: code, clientSecret, programVersion: '0.0.0-synthetic-e2e' }, headers: { 'idempotency-key': crypto.randomUUID() } });
    expect(response.status()).toBe(200);
    const device = DeviceResponseSchema.parse(await response.json()).device;
    return { client, device, authorization: 'Device ' + device.id + '.' + clientSecret };
}
async function deniedWrite(page: Page, path: string, data: object) {
    const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
    const result = await page.request.post(path, { data, headers: { origin: 'http://127.0.0.1:5173', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() } });
    expect(result.status()).toBe(403); expect(await result.json()).toMatchObject({ code: 'FORBIDDEN' });
}
test('DEV-02 DEV-04 DEV-05：管理员维护桌位配对吊销，前台仅自身设备，保洁无设备入口', async ({ page, browser }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await reportLogin(page);
    const firstBuilding = await building(page), secondBuilding = await building(page);
    const name = '合成设备桌位' + crypto.randomUUID().slice(0, 8);
    await devicesPage(page); await page.getByRole('button', { name: '新增桌位', exact: true }).click();
    let editor = page.getByRole('group', { name: '新增桌位', exact: true });
    await editor.getByLabel('桌位名称', { exact: true }).fill(name);
    await editor.getByLabel(firstBuilding.name, { exact: true }).check();
    await editor.getByLabel('合成前台', { exact: true }).check();
    await editor.getByRole('button', { name: '保存桌位', exact: true }).click();
    await expect(editor).toHaveCount(0);
    let desk = DesksResponseSchema.parse(await (await page.request.get('/api/desks')).json()).desks.find(item => item.name === name)!;
    expect(desk.staffIds).toEqual([frontId]); expect(desk.buildingIds).toEqual([firstBuilding.id]);
    const deskCard = page.getByTestId('desk-' + desk.id);
    await deskCard.getByRole('button', { name: '编辑桌位', exact: true }).click();
    editor = page.getByRole('group', { name: '编辑桌位', exact: true });
    await editor.getByLabel(secondBuilding.name, { exact: true }).check();
    await editor.getByLabel('桌位启用', { exact: true }).uncheck();
    await editor.getByRole('button', { name: '保存桌位', exact: true }).click();
    await expect(deskCard).toContainText('桌位停用');
    await expect(deskCard.getByRole('button', { name: '生成一次性配对码', exact: true })).toHaveCount(0);
    await deskCard.getByRole('button', { name: '编辑桌位', exact: true }).click();
    await editor.getByLabel('桌位启用', { exact: true }).check();
    await editor.getByRole('button', { name: '保存桌位', exact: true }).click();
    await expect(deskCard).toContainText('桌位启用'); await expect(deskCard).toContainText(secondBuilding.name);
    await deskCard.getByRole('button', { name: '生成一次性配对码', exact: true }).click();
    const displayedCode = page.getByTestId('pairing-code');
    await expect(displayedCode).toBeVisible(); const code = (await displayedCode.innerText()).trim();
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain(code);
    const bridge = await bridgePair(code), front = await browser.newPage(), cleaner = await browser.newPage();
    front.on('pageerror', error => errors.push('front: ' + error.message));
    cleaner.on('pageerror', error => errors.push('cleaner: ' + error.message));
    try {
        await page.getByRole('button', { name: '关闭配对信息', exact: true }).click();
        await page.getByRole('button', { name: '刷新设备状态', exact: true }).click();
        await expect(page.getByTestId('device-' + bridge.device.id)).toContainText('桥接离线');
        const beat = await bridge.client.post('/api/bridge/heartbeat', { data: { programVersion: '0.0.0-synthetic-e2e', adapterState: 'READY', executingCommandId: null }, headers: { authorization: bridge.authorization, 'idempotency-key': crypto.randomUUID() } });
        expect(beat.status()).toBe(200);
        await page.getByRole('button', { name: '刷新设备状态', exact: true }).click();
        await expect(page.getByTestId('device-' + bridge.device.id)).toContainText('桥接在线');
        await expect(page.getByTestId('device-' + bridge.device.id)).toContainText('门锁适配器：可用');
        const hiddenDesk = DeskResponseSchema.parse(await reportWrite(page, '/desks', { name: '合成其他桌位' + crypto.randomUUID().slice(0, 8), buildingIds: [secondBuilding.id], staffIds: [adminId] })).desk;
        await reportLogin(front, '合成前台'); await front.setViewportSize({ width: 360, height: 780 }); await devicesPage(front);
        await expect(front.getByTestId('desk-' + desk.id)).toBeVisible();
        await expect(front.getByTestId('device-' + bridge.device.id)).toBeVisible();
        await expect(front.getByTestId('desk-' + hiddenDesk.id)).toHaveCount(0);
        for (const label of ['新增桌位', '编辑桌位', '生成一次性配对码', '吊销此设备'])
            await expect(front.getByRole('button', { name: label, exact: true })).toHaveCount(0);
        await expect(front.getByTestId('device-pairings')).toHaveCount(0);
        expect((await front.request.get('/api/device-pairings')).status()).toBe(403);
        expect((await front.request.get('/api/devices/operations/' + crypto.randomUUID())).status()).toBe(403);
        await deniedWrite(front, '/api/devices/' + bridge.device.id + '/revoke', { expectedVersion: bridge.device.version, reason: '合成无权拒绝' });
        expect(await front.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 360, scroll: 360 });
        await front.screenshot({ path: '.runtime/m8-device-web/' + info.project.name + '-front-mobile.png', fullPage: true });
        await deskCard.getByRole('button', { name: '编辑桌位', exact: true }).click();
        await editor.getByLabel('合成前台', { exact: true }).uncheck();
        await editor.getByRole('button', { name: '保存桌位', exact: true }).click();
        await expect(editor).toHaveCount(0);
        await front.getByRole('button', { name: '刷新设备状态', exact: true }).click();
        await expect(front.getByTestId('desk-' + desk.id)).toHaveCount(0);
        expect(DevicesResponseSchema.parse(await (await front.request.get('/api/devices')).json()).devices.some(item => item.id === bridge.device.id)).toBe(false);
        await reportLogin(cleaner, '合成保洁');
        await expect(cleaner.getByRole('link', { name: '设备与桌位', exact: true })).toHaveCount(0);
        await cleaner.goto('/devices'); await expect(cleaner.getByRole('heading', { name: '当前岗位无权查看此页面' })).toBeVisible();
        expect((await cleaner.request.get('/api/devices')).status()).toBe(403);
        await page.getByTestId('device-' + bridge.device.id).getByRole('button', { name: '吊销此设备', exact: true }).click();
        await page.getByLabel('处理原因', { exact: true }).fill('合成设备验收后吊销');
        await page.getByRole('button', { name: '确认吊销设备', exact: true }).click();
        await expect(page.getByTestId('device-' + bridge.device.id)).toContainText('设备已吊销');
        const denied = await bridge.client.post('/api/bridge/heartbeat', { data: { programVersion: '0.0.0-synthetic-e2e', adapterState: 'READY', executingCommandId: null }, headers: { authorization: bridge.authorization, 'idempotency-key': crypto.randomUUID() } });
        expect(denied.status()).toBe(403); expect(await denied.json()).toMatchObject({ code: 'DEVICE_REVOKED' });
        desk = DesksResponseSchema.parse(await (await page.request.get('/api/desks')).json()).desks.find(item => item.id === desk.id)!;
        expect(desk.buildingIds.sort()).toEqual([firstBuilding.id, secondBuilding.id].sort()); expect(desk.staffIds).toEqual([]);
        expect(errors).toEqual([]);
    } finally { await Promise.all([bridge.client.dispose(), front.close(), cleaner.close()]); }
});
test('DEV-02：配对生成丢响应后刷新核对原回执，不重现秘密，撤销后重新生成', async ({ page }) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await reportLogin(page); await page.setViewportSize({ width: 360, height: 780 });
    const targetBuilding = await building(page);
    const desk = DeskResponseSchema.parse(await reportWrite(page, '/desks', { name: '合成配对恢复' + crypto.randomUUID().slice(0, 8), buildingIds: [targetBuilding.id], staffIds: [adminId] })).desk;
    await devicesPage(page);
    let pairingId = '', originalKey = '', requests = 0;
    await page.route('**/api/device-pairings', async route => {
        if (route.request().method() !== 'POST') { await route.continue(); return; }
        requests++; originalKey = route.request().headers()['idempotency-key'] ?? '';
        const response = await route.fetch(); expect(response.status()).toBe(201);
        pairingId = CreateDevicePairingResponseSchema.parse(await response.json()).pairing.id;
        await route.abort('connectionfailed');
    });
    await page.getByTestId('desk-' + desk.id).getByRole('button', { name: '生成一次性配对码', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('结果待核对');
    await page.unrouteAll({ behavior: 'wait' });
    expect(requests).toBe(1); expect(originalKey).toMatch(/^[a-f0-9-]{36}$/);
    const saved = await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
    expect(saved).toContain(originalKey); expect(saved).not.toContain('pairingCode'); expect(saved).not.toContain('clientSecret');
    await page.reload(); await page.getByRole('button', { name: '用原请求核对', exact: true }).click();
    await expect(page.getByTestId('pairing-result')).toContainText('配对码无法再次显示');
    await expect(page.getByTestId('pairing-code')).toHaveCount(0);
    expect(DevicePairingsResponseSchema.parse(await (await page.request.get('/api/device-pairings')).json()).pairings.filter(item => item.deskId === desk.id)).toHaveLength(1);
    await page.getByTestId('pairing-result').getByRole('button', { name: '撤销这条配对申请', exact: true }).click();
    await page.getByLabel('处理原因', { exact: true }).fill('合成原配对码未取得');
    await page.getByRole('button', { name: '确认撤销配对申请', exact: true }).click();
    await expect(page.getByTestId('pairing-' + pairingId)).toContainText('已撤销');
    await page.getByTestId('desk-' + desk.id).getByRole('button', { name: '生成一次性配对码', exact: true }).click();
    await expect(page.getByTestId('pairing-code')).toBeVisible();
    const fresh = (await page.getByTestId('pairing-code').innerText()).trim();
    expect(fresh).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain(fresh);
    await page.reload(); await expect(page.getByTestId('pairing-code')).toHaveCount(0);
    const states = DevicePairingsResponseSchema.parse(await (await page.request.get('/api/device-pairings')).json()).pairings.filter(item => item.deskId === desk.id).map(item => item.state).sort();
    expect(states).toEqual(['ACTIVE', 'REVOKED']);
    expect(await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 360, scroll: 360 });
    expect(errors).toEqual([]);
});
