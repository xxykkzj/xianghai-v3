import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { capabilitiesForRoles, SessionResponseSchema, type Role } from '@hms/contracts';
import { useSession } from '../stores/session';
import { RequestFailure } from '../api';
import { useDeviceWorkspace } from './workspace';
const mock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), request: mock.request }));
const actor = '00000000-0000-4000-8000-000000000001';
const desk = { id: '00000000-0000-4000-8000-000000000002', version: 3, name: '合成前台桌位', active: true, buildingIds: [actor], staffIds: [actor] };
const pairing = { id: '00000000-0000-4000-8000-000000000003', deskId: desk.id, state: 'ACTIVE' as const, createdAt: '2099-01-01T00:00:00Z', expiresAt: '2099-01-01T00:10:00Z' };
const first = { pairing, code: 'S'.repeat(43), codeAvailable: true };
const receipt = { pairing, code: null, codeAvailable: false };
let storage: Map<string, string>;
let persisted: string[];
const scopes: ReturnType<typeof effectScope>[] = [];
function login(role: Role) {
    const session = useSession();
    session.acceptLogin(SessionResponseSchema.parse({ staff: { id: actor, name: '合成人员', status: 'ACTIVE' }, roles: [role], capabilities: capabilitiesForRoles([role]), csrfToken: 'T'.repeat(43) }), session.epoch);
}
function workspace() {
    const scope = effectScope(); scopes.push(scope);
    return { scope, model: scope.run(() => useDeviceWorkspace())! };
}
function read(url: string) {
    if (url === '/api/desks') return { desks: [desk] };
    if (url === '/api/devices') return { devices: [] };
    if (url === '/api/buildings') return { buildings: [] };
    if (url === '/api/staff') return { staff: [] };
    if (url === '/api/device-pairings') return { pairings: [pairing] };
    throw new Error('Unexpected read ' + url);
}
beforeEach(() => {
    setActivePinia(createPinia()); mock.request.mockReset(); storage = new Map(); persisted = [];
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { persisted.push(value); storage.set(key, value); }, removeItem: (key: string) => storage.delete(key) });
    mock.request.mockImplementation(async (url: string) => read(url));
});
afterEach(() => { for (const scope of scopes.splice(0)) scope.stop(); vi.unstubAllGlobals(); });
it('DEV-02 DEV-05 前台只取设备、桌位和可读楼栋；直接调用管理动作也不会发送写请求', async () => {
    login('FRONT_DESK'); const { model } = workspace();
    await model.load(); await model.createPairing(desk); await model.saveDesk(desk, desk);
    expect(mock.request.mock.calls.map(call => call[0]).sort()).toEqual(['/api/buildings', '/api/desks', '/api/devices']);
    expect(model.canManage.value).toBe(false); expect(model.desks.value).toEqual([desk]);
});
it('DEV-02 保洁不会发起设备或配对读取', async () => {
    login('HOUSEKEEPING'); const { model } = workspace();
    await model.load(); await model.createPairing(desk);
    expect(mock.request).not.toHaveBeenCalled();
});
it('DEV-02 首次配对码只在当前作用域内存中，离开页面后清除，浏览器只短暂保存UUID', async () => {
    login('ADMIN'); const { model, scope } = workspace();
    mock.request.mockImplementation(async (url: string, _schema: unknown, options?: { method?: string }) => options?.method === 'POST' ? first : read(url));
    await model.createPairing(desk);
    expect(model.pairingResult.value).toEqual(first); expect(storage.size).toBe(0);
    expect(persisted).toHaveLength(1); expect(persisted[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(persisted.join('')).not.toContain(first.code);
    expect(mock.request.mock.calls[0]?.[2]).toMatchObject({ method: 'POST', body: { deskId: desk.id, expectedDeskVersion: 3 }, csrfToken: 'T'.repeat(43) });
    scope.stop(); expect(model.pairingResult.value).toBeNull();
});
it('DEV-02 丢响应后重用原key核对，重试code=null不会凭空恢复一次性配对码', async () => {
    login('ADMIN'); const { model } = workspace(); let writes = 0;
    mock.request.mockImplementation(async (url: string, _schema: unknown, options?: { method?: string }) => {
        if (options?.method === 'POST') { if (++writes === 1) throw new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应'); return receipt; }
        return read(url);
    });
    await model.createPairing(desk);
    const key = model.operation.pendingKey.value; expect(key).toMatch(/^[a-f0-9-]{36}$/);
    expect([...storage.values()]).toEqual([key]); expect(JSON.stringify([...storage])).not.toContain('SSSSS');
    await model.operation.reconcile();
    const sent = mock.request.mock.calls.filter(call => call[2]?.method === 'POST');
    expect(sent).toHaveLength(2); expect(sent[0]?.[2].idempotencyKey).toBe(sent[1]?.[2].idempotencyKey);
    expect(model.pairingResult.value).toEqual(receipt); expect(storage.size).toBe(0);
});
it('DEV-02 刷新后只读取设备专用安全回执，不重发配对；不会调用住宿回执', async () => {
    login('ADMIN'); const key = '00000000-0000-4000-8000-000000000009';
    storage.set('hms:reservation-operation:' + actor + ':devices', key);
    mock.request.mockImplementation(async (url: string) => url === '/api/devices/operations/' + key ? { state: 'COMPLETED', status: 201, body: receipt } : read(url));
    const { model } = workspace(); await model.operation.reconcile();
    expect(mock.request.mock.calls[0]?.[0]).toBe('/api/devices/operations/' + key);
    expect(mock.request.mock.calls.every(call => !call[2]?.method)).toBe(true);
    expect(model.pairingResult.value).toEqual(receipt); expect(storage.size).toBe(0);
});
it('DEV-02 IAM-04 退出登录后的迟到配对响应不能重新显示秘密或管理资料', async () => {
    login('ADMIN'); const { model } = workspace(); let resolve: (value: unknown) => void = () => {};
    mock.request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const writing = model.createPairing(desk); useSession().clear(); resolve(first);
    await writing; await nextTick();
    expect(model.pairingResult.value).toBeNull(); expect(model.canManage.value).toBe(false);
    expect(mock.request).toHaveBeenCalledTimes(1);
});
