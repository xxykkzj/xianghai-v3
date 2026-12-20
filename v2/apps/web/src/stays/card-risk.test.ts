import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { CardRiskSnapshotSchema, type CardRiskAction } from '@hms/contracts';
import { RequestFailure, type Schema } from '../api';
import { roomLabel } from '../ledger/form';
import { useProtectedOperation } from '../reservations/operation';
import { useCardRiskConfirmation } from './card-risk';
const mock = vi.hoisted(() => ({ request: vi.fn(), epoch: 0 }));
vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), request: mock.request }));
vi.mock('../stores/session', () => ({ useSession: () => ({ get epoch() { return mock.epoch; }, session: { staff: { id: 'synthetic-risk-actor' }, csrfToken: 'synthetic-risk-csrf' }, refresh: async () => {} }) }));
const schema: Schema<unknown> = { parse: value => value };
const id = '00000000-0000-4000-8000-000000000001';
function snapshot(action: CardRiskAction, token = 'a') { return CardRiskSnapshotSchema.parse({ action, snapshot: token.repeat(64), rooms: [{ roomId: id, roomNumber: '合成101', buildingName: '合成东楼', cards: [], unboundCards: [], commands: [{ id, kind: 'ISSUE', state: 'UNKNOWN', validFrom: null, validUntil: null }], occupied: true, remedy: '同房仍有人在住，不能整房退房；先读卡核对。' }] }); }
function refusal(action: CardRiskAction, token = 'a', code = 'CARD_RISK_CONFIRMATION_REQUIRED') { return new RequestFailure('rejected', code, '请核对房卡风险', 'synthetic-risk-request', 409, { cardRisk: snapshot(action, token) }); }
let storage: Map<string, string>;
let durable: Record<string, string>;
const scopes: ReturnType<typeof effectScope>[] = [];
function context(sameKey = false) {
    const scope = effectScope(); scopes.push(scope);
    return scope.run(() => { const recovered = vi.fn(async () => {}), operation = useProtectedOperation('card-risk-unit', recovered, { recoverCard: sameKey }); return { operation, recovered, risk: useCardRiskConfirmation(operation, sameKey) }; })!;
}
beforeEach(() => {
    mock.request.mockReset(); mock.epoch = 0; storage = new Map();
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
    durable = {};
    vi.stubGlobal('localStorage', Object.assign(durable, {
        getItem: (key: string) => durable[key] ?? null,
        setItem: (key: string, value: string) => { durable[key] = value; },
        removeItem: (key: string) => { delete durable[key]; },
    }));
});
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()); vi.unstubAllGlobals(); });
it.each(['ALLOCATE', 'WALK_IN', 'TEAM_ADD', 'MOVE', 'CHECK_IN'] as const)('KEY-09 Q11 %s requires explicit review and gives changed confirmation body a new UUID', async action => {
    const { risk, recovered } = context(); const body = { expectedVersion: 2, target: 'synthetic-original' };
    mock.request.mockRejectedValueOnce(refusal(action)).mockResolvedValueOnce({ saved: true });
    await risk.run(action, '/api/synthetic-risk', body, schema);
    expect(risk.pending.value).toEqual(snapshot(action)); expect(risk.confirmed.value).toBe(false);
    expect(risk.pending.value?.rooms.map(roomLabel)).toEqual(['合成东楼/合成101']);
    await risk.confirm(); expect(mock.request).toHaveBeenCalledTimes(1);
    body.target = 'changed-after-request'; risk.confirmed.value = true; await risk.confirm();
    expect(mock.request).toHaveBeenCalledTimes(2);
    const first = mock.request.mock.calls[0]?.[2], second = mock.request.mock.calls[1]?.[2];
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
    expect(second.body).toEqual({ expectedVersion: 2, target: 'synthetic-original', cardRiskConfirmation: { snapshot: 'a'.repeat(64), confirmed: true } });
    expect(risk.pending.value).toBeNull(); expect(recovered).toHaveBeenCalledOnce(); expect(storage.size).toBe(0);
});
it('KEY-09 Q11 stale risk requires a fresh unchecked snapshot and never automatically confirms it', async () => {
    const { risk } = context();
    mock.request.mockRejectedValueOnce(refusal('MOVE')).mockRejectedValueOnce(refusal('MOVE', 'b', 'CARD_RISK_CONFIRMATION_STALE')).mockResolvedValueOnce({ saved: true });
    await risk.run('MOVE', '/api/move', { target: id }, schema); risk.confirmed.value = true; await risk.confirm();
    expect(risk.pending.value?.snapshot).toBe('b'.repeat(64)); expect(risk.stale.value).toBe(true); expect(risk.confirmed.value).toBe(false);
    await risk.confirm(); expect(mock.request).toHaveBeenCalledTimes(2);
    risk.confirmed.value = true; await risk.confirm();
    expect(new Set(mock.request.mock.calls.map(call => call[2].idempotencyKey)).size).toBe(3);
    expect(mock.request.mock.calls[2]?.[2].body.cardRiskConfirmation.snapshot).toBe('b'.repeat(64));
});
it.each(['malformed', 'wrong-action', 'hard-block'] as const)('KEY-09 Q11 %s rejection stays closed and retains the original structured error', async variant => {
    const { risk, operation } = context();
    const failure = variant === 'hard-block' ? new RequestFailure('rejected', 'ROOM_DEVICE_EXECUTION_BLOCKED', '设备结果待核对', undefined, 409)
        : new RequestFailure('rejected', 'CARD_RISK_CONFIRMATION_REQUIRED', '请核对风险', undefined, 409, { cardRisk: variant === 'malformed' ? { snapshot: 'bad' } : snapshot('MOVE') });
    mock.request.mockRejectedValueOnce(failure);
    await risk.run('CHECK_IN', '/api/check-in', {}, schema); risk.confirmed.value = true; await risk.confirm();
    expect(risk.pending.value).toBeNull(); expect(operation.failure.value).toBe(failure); expect(mock.request).toHaveBeenCalledTimes(1);
});
it('KEY-09 Q11 lost refusal reuses the old request before an explicit confirmation creates a new one', async () => {
    const { risk } = context();
    mock.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应')).mockRejectedValueOnce(refusal('ALLOCATE')).mockResolvedValueOnce({ saved: true });
    await risk.run('ALLOCATE', '/api/allocation', { roomId: id }, schema);
    expect(risk.pending.value).toBeNull(); await risk.noticeOperation.reconcile();
    expect(risk.pending.value).toEqual(snapshot('ALLOCATE'));
    expect(mock.request.mock.calls[0]?.[2].idempotencyKey).toBe(mock.request.mock.calls[1]?.[2].idempotencyKey);
    risk.confirmed.value = true; await risk.confirm();
    expect(mock.request.mock.calls[2]?.[2].idempotencyKey).not.toBe(mock.request.mock.calls[1]?.[2].idempotencyKey);
});
it('KEY-09 Q11 lost confirmed result remains the original confirmed request and is never automatically sent with a new key', async () => {
    const { risk } = context();
    mock.request.mockRejectedValueOnce(refusal('CHECK_IN')).mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应')).mockResolvedValueOnce({ saved: true });
    await risk.run('CHECK_IN', '/api/check-in', {}, schema); risk.confirmed.value = true; await risk.confirm();
    expect(risk.pending.value).toBeNull(); await risk.confirm(); expect(mock.request).toHaveBeenCalledTimes(2);
    await risk.noticeOperation.reconcile();
    expect(mock.request.mock.calls[1]?.[2]).toEqual(mock.request.mock.calls[2]?.[2]);
});
it('KEY-09 Q11 cancel discards the frozen form and scope disposal removes visible risk data', async () => {
    const { risk } = context(); mock.request.mockRejectedValueOnce(refusal('TEAM_ADD'));
    await risk.run('TEAM_ADD', '/api/team-add', {}, schema); risk.cancel(); risk.confirmed.value = true; await risk.confirm();
    expect(mock.request).toHaveBeenCalledTimes(1); expect(risk.pending.value).toBeNull();
    mock.request.mockRejectedValueOnce(refusal('TEAM_ADD')); await risk.run('TEAM_ADD', '/api/team-add', {}, schema);
    scopes[0]!.stop(); expect(risk.pending.value).toBeNull();
});

it('KEY-09 Q11 changing the target requires cancelling the frozen proposal and reviewing the new risk', async () => {
    const { risk } = context();
    mock.request.mockRejectedValueOnce(refusal('ALLOCATE')).mockRejectedValueOnce(refusal('ALLOCATE', 'b')).mockResolvedValueOnce({ saved: true });
    await risk.run('ALLOCATE', '/api/allocation', { target: 'first' }, schema);
    await risk.run('ALLOCATE', '/api/allocation', { target: 'second' }, schema);
    expect(mock.request).toHaveBeenCalledTimes(1);
    risk.cancel(); await risk.run('ALLOCATE', '/api/allocation', { target: 'second' }, schema);
    expect(risk.pending.value?.snapshot).toBe('b'.repeat(64)); expect(risk.confirmed.value).toBe(false);
    risk.confirmed.value = true; await risk.confirm();
    expect(mock.request.mock.calls[2]?.[2].body).toEqual({ target: 'second', cardRiskConfirmation: { snapshot: 'b'.repeat(64), confirmed: true } });
});
it('KEY-09 Q11 an authorization epoch change discards the risk before it can confirm', async () => {
    const { risk } = context(); mock.request.mockRejectedValueOnce(refusal('CHECK_IN'));
    await risk.run('CHECK_IN', '/api/check-in', {}, schema); mock.epoch++; risk.confirmed.value = true;
    await risk.confirm(); expect(risk.pending.value).toBeNull(); expect(mock.request).toHaveBeenCalledTimes(1);
});

it.each(['POST', 'PATCH'] as const)('LED-02 台账 %s 用原幂等键确认，风险变化须重新核对', async method => {
    const { risk, recovered } = context(true);
    const original = { target: '合成原房间' };
    mock.request.mockRejectedValueOnce(refusal('WALK_IN'))
        .mockRejectedValueOnce(refusal('WALK_IN', 'b', 'CARD_RISK_CONFIRMATION_STALE'))
        .mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应'))
        .mockResolvedValueOnce({ state: 'NOT_FOUND' })
        .mockResolvedValueOnce({ saved: true });
    const url = method === 'PATCH' ? '/api/card-batches/' + id + '/rooms' : '/api/card-batches';
    await risk.run('WALK_IN', url, original, schema, method);
    original.target = '合成更改房间';
    risk.confirmed.value = true; await risk.confirm();
    expect(risk.pending.value?.snapshot).toBe('b'.repeat(64));
    expect(risk.confirmed.value).toBe(false);
    await risk.confirm();
    expect(mock.request).toHaveBeenCalledTimes(2);
    risk.confirmed.value = true; await risk.confirm();
    await risk.noticeOperation.reconcile();
    const [first, retry, staleRetry, , recovery] = mock.request.mock.calls.map(call => call[2]);
    expect(first.method).toBe(method);
    expect(retry).toMatchObject({ idempotencyKey: first.idempotencyKey, method,
        body: { target: '合成原房间', confirmCardRisk: { snapshot: 'a'.repeat(64), confirmed: true } } });
    expect(staleRetry).toMatchObject({ idempotencyKey: first.idempotencyKey, method,
        body: { target: '合成原房间', confirmCardRisk: { snapshot: 'b'.repeat(64), confirmed: true } } });
    expect(recovery).toEqual(staleRetry);
    expect(recovered).toHaveBeenCalledOnce();
    expect(storage.size).toBe(0);
});

it.each(['saved', 'provisional'] as const)('LED-02 已确认的风险提交重开后先核对原键（%s）', async outcome => {
    const { risk } = context(true);
    mock.request.mockRejectedValueOnce(refusal('WALK_IN'))
        .mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应'));
    await risk.run('WALK_IN', '/api/card-batches', { recipient: '合成勿存领卡人' }, schema);
    risk.confirmed.value = true;
    await risk.confirm();
    const key = mock.request.mock.calls[1]?.[2].idempotencyKey as string;
    const storageKey = 'hms:reservation-operation:synthetic-risk-actor:card-risk-unit:' + key;
    expect(JSON.parse(durable[storageKey]!)).toEqual({ action: 'CONFIRM_RISK', at: expect.any(String) });
    scopes[0]!.stop();

    const { operation, recovered } = context(true);
    const receiptUrl = '/api/reservation-operations/' + key;
    if (outcome === 'saved') mock.request.mockResolvedValueOnce({ state: 'COMPLETED', status: 201, body: { saved: true } });
    else {
        mock.request.mockResolvedValueOnce({ state: 'COMPLETED', status: 409, body: {
            code: 'CARD_RISK_CONFIRMATION_REQUIRED', message: '请核对房卡风险', requestId: id,
            details: { cardRisk: snapshot('WALK_IN') },
        } }).mockResolvedValueOnce({ state: 'COMPLETED', status: 409, body: {
            code: 'OPERATION_ABANDONED', message: '已放弃', requestId: id,
        } });
    }
    await operation.reconcileOnOpen();
    expect(mock.request.mock.calls[2]?.[0]).toBe(receiptUrl);
    if (outcome === 'saved') {
        expect(recovered).toHaveBeenCalledWith({ saved: true });
        expect(mock.request).toHaveBeenCalledTimes(3);
    } else {
        expect(mock.request.mock.calls[3]).toMatchObject([receiptUrl + '/abandon-card', expect.anything(), {
            method: 'POST', idempotencyKey: key,
        }]);
        expect(operation.failure.value?.code).toBe('OPERATION_ABANDONED');
        expect(recovered).not.toHaveBeenCalled();
    }
    expect(durable[storageKey]).toBeUndefined();
});
