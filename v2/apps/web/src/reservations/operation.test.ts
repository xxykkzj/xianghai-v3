import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { RequestFailure, type Schema } from '../api';
import { useProtectedOperation } from './operation';
const mocks = vi.hoisted(() => ({ epoch: 0, request: vi.fn(), refresh: vi.fn(async () => undefined) }));
vi.mock('../api', async (original) => ({ ...await original<typeof import('../api')>(), request: mocks.request }));
vi.mock('../stores/session', () => ({ useSession: () => ({ get epoch(){return mocks.epoch;}, session: { staff: { id: 'synthetic-actor' }, csrfToken: 'synthetic-csrf-token' }, refresh: mocks.refresh }) }));
const storageKey = 'hms:reservation-operation:synthetic-actor:draft:synthetic-draft';
const schema: Schema<unknown> = { parse: (value) => value };
let storage: Map<string, string>;
let local: { getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };
beforeEach(() => {
  vi.clearAllMocks(); mocks.epoch=0; mocks.request.mockReset(); storage = new Map();
  local = { getItem: vi.fn((key: string) => storage.get(key) ?? null), setItem: vi.fn((key: string, value: string) => { storage.set(key, value); }), removeItem: vi.fn((key: string) => { storage.delete(key); }) };
  vi.stubGlobal('sessionStorage', local);
});
afterEach(() => vi.unstubAllGlobals());
describe('RES-06 RES-07: protected browser operation recovery', () => {
  it('persists only UUID and replays the original in-memory payload with the same key after a lost response', async () => {
    const recovered = vi.fn(async () => undefined); const operation = useProtectedOperation('draft:synthetic-draft', recovered);
    const body = { document: 'SYNTHETIC-PASSPORT-ONLY', name: '合成访客' };
    mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '合成丢响应'));
    await operation.run('/api/reservation-drafts/synthetic-draft', body, schema, 'PUT');
    const key = storage.get(storageKey); expect(key).toMatch(/^[a-f\d-]{36}$/); expect(JSON.stringify([...storage])).not.toMatch(/PASSPORT|合成访客|csrf/);
    body.document = 'changed-after-send';
    mocks.request.mockResolvedValueOnce({ saved: true }); await operation.reconcile();
    expect(mocks.request.mock.calls[1]?.[2]).toMatchObject({ body: { document: 'SYNTHETIC-PASSPORT-ONLY', name: '合成访客' }, idempotencyKey: key });
    expect(recovered).toHaveBeenCalledWith({ saved: true }); expect(storage.size).toBe(0);
  });
  it('refresh reads the receipt without sending personal request content again', async () => {
    const key = crypto.randomUUID(); storage.set(storageKey, key);
    const recovered = vi.fn(async () => undefined); const operation = useProtectedOperation('draft:synthetic-draft', recovered);
    mocks.request.mockResolvedValueOnce({ state: 'COMPLETED', status: 201, body: { saved: true } }); await operation.reconcile();
    expect(mocks.request).toHaveBeenCalledWith(`/api/reservation-operations/${key}`, expect.anything());
    expect(recovered).toHaveBeenCalledWith({ saved: true }); expect(operation.blocked.value).toBe(false);
  });
  it('missing or unreadable receipts never clear an unresolved operation', async () => {
    const key = crypto.randomUUID(); storage.set(storageKey, key); const operation = useProtectedOperation('draft:synthetic-draft', async () => undefined);
    mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' }); await operation.reconcile();
    expect(operation.blocked.value).toBe(true); expect(storage.get(storageKey)).toBe(key);
    mocks.request.mockRejectedValueOnce(new RequestFailure('rejected', 'NOT_FOUND', '回执路由不可用', undefined, 404)); await operation.reconcile();
    expect(operation.blocked.value).toBe(true); expect(storage.get(storageKey)).toBe(key);
    expect(operation.failure.value?.kind).toBe('unknown');
  });
  it('storage unavailable prevents the request; authentication loss preserves the original operation', async () => {
    local.setItem.mockImplementationOnce(() => { throw new Error('Synthetic quota'); });
    const operation = useProtectedOperation('draft:synthetic-draft', async () => undefined);
    await operation.run('/api/reservations', {}, schema); expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockRejectedValueOnce(new RequestFailure('rejected', 'AUTH_REQUIRED', '会话失效', undefined, 401));
    await operation.run('/api/reservations', {}, schema); expect(storage.size).toBe(1); expect(operation.blocked.value).toBe(true); expect(mocks.refresh).toHaveBeenCalledOnce();
  });
  it('re-entering a draft keeps the original key and a body mismatch cannot discard that key', async () => {
    const key = crypto.randomUUID(); storage.set(storageKey, key);
    const operation = useProtectedOperation('draft:synthetic-draft', async () => undefined);
    mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' }); await operation.reconcile();
    expect(operation.canReenterDraft.value).toBe(true);
    mocks.request.mockRejectedValueOnce(new RequestFailure('rejected', 'IDEMPOTENCY_CONFLICT', '原编号已处理其他内容', undefined, 409));
    await operation.retryDraft(`/api/reservation-drafts/${crypto.randomUUID()}`, { expectedVersion: 0, payload: {} }, schema);
    expect(mocks.request.mock.calls[1]?.[2]).toMatchObject({ idempotencyKey: key, method: 'PUT' });
    expect(storage.get(storageKey)).toBe(key); expect(operation.failure.value?.kind).toBe('unknown');
  });
  it('a late successful response cannot navigate or clear recovery after the owning page is disposed', async () => {
    let resolve: ((body: unknown) => void) | undefined;
    mocks.request.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const recovered = vi.fn(async () => undefined); const scope = effectScope();
    const operation = scope.run(() => useProtectedOperation('draft:synthetic-draft', recovered));
    if (!operation) throw new Error('Missing scope');
    const pending = operation.run('/api/reservations', {}, schema); scope.stop(); resolve?.({ saved: true }); await pending;
    expect(recovered).not.toHaveBeenCalled(); expect(storage.size).toBe(1);
  });
  it('an explicit refusal clears the key, but a confirmed result with failed local cleanup stays recoverable', async () => {
    const recovered = vi.fn(async () => undefined); const operation = useProtectedOperation('draft:synthetic-draft', recovered);
    mocks.request.mockRejectedValueOnce(new RequestFailure('rejected', 'VALIDATION_ERROR', '明确拒绝', undefined, 400));
    await operation.run('/api/reservations', {}, schema); expect(storage.size).toBe(0);
    local.removeItem.mockImplementationOnce(() => { throw new Error('Synthetic storage unavailable'); });
    mocks.request.mockResolvedValueOnce({ saved: true }); await operation.run('/api/reservations', {}, schema);
    expect(operation.failure.value?.code).toBe('RECOVERY_UNAVAILABLE'); expect(operation.blocked.value).toBe(true); expect(storage.size).toBe(1);
  });
});

it('IAM-04 a session change prevents late business results and old operation replays', async () => {
  let finish:(value:unknown)=>void=()=>{};mocks.request.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  const recovered=vi.fn(async()=>undefined),operation=useProtectedOperation('draft:synthetic-draft',recovered);
  const pending=operation.run('/api/reservations',{},schema);mocks.epoch++;finish({saved:true});await pending;
  expect(recovered).not.toHaveBeenCalled();expect(storage.size).toBe(1);await operation.reconcile();expect(mocks.request).toHaveBeenCalledTimes(1);
});

describe('INV-G KEY-03 card registration after reopening the browser', () => {
  const cardId = '00000000-0000-4000-8000-000000000123';
  const url = `/api/key-cards/${cardId}/record-return`;
  const original = { expectedVersion: 4, occurrence: { kind: 'NOW' }, confirmedReturned: true };
  const recoverCard = { recoverCard: true };
  const prefix = 'hms:reservation-operation:synthetic-actor:key-cards:';
  let durable: Record<string, string>;
  beforeEach(() => {
    durable = {};
    Object.defineProperties(durable, {
      getItem: { value: (key: string) => durable[key] ?? null },
      setItem: { value: (key: string, value: string) => { durable[key] = value; } },
      removeItem: { value: (key: string) => { delete durable[key]; } },
    });
    vi.stubGlobal('localStorage', durable);
  });

  it.each(['create', 'rooms', 'departure'] as const)('recovers ledger %s by the original key after reopening', async kind => {
    const op = useProtectedOperation('card-ledger', vi.fn(), { recoverLedger: true });
    const base = '/api/card-batches';
    const url = kind === 'create' ? base : `${base}/${cardId}/${kind === 'rooms' ? 'rooms' : 'returns'}`;
    const method = kind === 'rooms' ? 'PATCH' : 'POST';
    const body = kind === 'departure' ? { count: 1, expectedReturnedCount: 2, confirmDeparture: true, departureLinkIds: [cardId],
      expectedStayVersions: { [cardId]: 3 }, markedDisabledInLock: true, expectedRoomLinkIds: [cardId, crypto.randomUUID()] }
      : kind === 'rooms' ? { action: 'add', rooms: [{ roomId: cardId }] } : { recipientName: '合成领卡人', remarks: '合成备注' };
    mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '断网'));
    await op.run(url, body, schema, method);
    const key = op.pendingKey.value;
    expect(storage.size).toBe(0);
    expect(JSON.stringify(durable)).not.toMatch(/合成领卡人|合成备注/);
    const restored = useProtectedOperation('card-ledger', vi.fn(), { recoverLedger: true });
    const receiptUrl = `/api/reservation-operations/${key}`;
    mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' }).mockResolvedValueOnce(kind === 'departure' ? { saved: true }
      : { state: 'COMPLETED', status: 409, body: { code: 'OPERATION_ABANDONED', message: '已封存', requestId: 'synthetic' } });
    await restored.reconcileOnOpen();
    expect(mocks.request.mock.calls[1]?.[0]).toBe(receiptUrl);
    expect(mocks.request.mock.calls[2]?.[0]).toBe(kind === 'departure' ? url : receiptUrl + '/abandon-card');
    expect(mocks.request.mock.calls[2]?.[2]).toMatchObject({ method: 'POST', idempotencyKey: key, body: kind === 'departure' ? body : {} });
    expect(restored.blocked.value).toBe(false);
    expect(Object.keys(durable)).toEqual([]);
  });

  it.each([
    ['replay', 'LEDGER_RETURN_STALE', '情况已变化，请刷新后重新确认'],
    ['receipt', 'STAY_SELECTION_INVALID', '选中的住宿段已变化'],
  ] as const)('收卡恢复收到 %s 拒绝后保留批次信息直到确认', async (route, code, message) => {
    const ledgerOptions = { recoverLedger: true };
    const op = useProtectedOperation('card-ledger', vi.fn(), ledgerOptions);
    const returnUrl = `/api/card-batches/${cardId}/returns`;
    const body = { count: 2, expectedReturnedCount: 0, confirmDeparture: true, departureLinkIds: [cardId],
      expectedStayVersions: { [cardId]: 3 } };
    mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '断网'));
    await op.run(returnUrl, body, schema, 'POST',
      { action: 'LEDGER', recipientName: '合成领卡人', departureRoomLabels: ['合成楼/101'] });
    const key = op.pendingKey.value;
    const restored = useProtectedOperation('card-ledger', vi.fn(), ledgerOptions);
    if (route === 'replay') {
      mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' })
        .mockRejectedValueOnce(new RequestFailure('rejected', code, message, 'synthetic', 409));
    } else {
      mocks.request.mockResolvedValueOnce({ state: 'COMPLETED', status: 409, body: { code, message, requestId: 'synthetic' } });
    }
    await restored.reconcileOnOpen();
    if (route === 'replay') {
      expect(mocks.request.mock.calls[2]?.[2]).toMatchObject({ idempotencyKey: key });
      expect(mocks.request.mock.calls[2]?.[2]?.body).toEqual(body);
    }
    expect(restored.failure.value).toMatchObject({ code, requestId: 'synthetic' });
    const notice = restored.failure.value?.message;
    expect(notice).toContain('合成领卡人');
    expect(notice).toContain('本次收回 2 张');
    expect(notice).toContain('合成楼/101');
    expect(notice).toContain(message);
    expect(Object.keys(durable)).toHaveLength(1);

    const reopened = useProtectedOperation('card-ledger', vi.fn(), ledgerOptions);
    await reopened.reconcileOnOpen();
    await reopened.reconcile();
    expect(reopened.failure.value?.message).toBe(notice);
    expect(reopened.awaitingAcknowledgement.value).toBe(true);
    expect(reopened.blocked.value).toBe(true);
    expect(mocks.request).toHaveBeenCalledTimes(route === 'replay' ? 3 : 2);

    await reopened.acknowledge();
    expect(reopened.failure.value).toBeNull();
    expect(reopened.awaitingAcknowledgement.value).toBe(false);
    expect(reopened.blocked.value).toBe(false);
    expect(Object.keys(durable)).toEqual([]);
  });

  it.each(['receipt', 'replay'] as const)('checks the original key first and resolves through %s', async route => {
    const op = useProtectedOperation('key-cards', async () => undefined, recoverCard);
    mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '断网'));
    await op.run(url, original, schema, 'POST', { action: 'RETURN', roomNumber: '101', replay: { cardId, expectedVersion: 4 } });
    const key = op.pendingKey.value;
    expect(storage.size).toBe(0);
    expect(JSON.parse(durable[prefix + key]!)).toEqual({ action: 'RETURN', roomNumber: '101', at: expect.any(String), replay: { cardId, expectedVersion: 4 } });
    const recovered = vi.fn(async () => undefined);
    const restored = useProtectedOperation('key-cards', recovered, recoverCard);
    const result = { saved: true };
    if (route === 'receipt') mocks.request.mockResolvedValueOnce({ state: 'COMPLETED', status: 200, body: result });
    else mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' }).mockResolvedValueOnce(result);
    await restored.reconcileOnOpen();
    expect(mocks.request.mock.calls[1]).toEqual([`/api/reservation-operations/${key}`, expect.anything()]);
    if (route === 'replay') expect(mocks.request.mock.calls[2]).toEqual([url, expect.anything(), expect.objectContaining({ method: 'POST', body: original, idempotencyKey: key })]);
    else expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(recovered).toHaveBeenCalledWith(result);
    expect(restored.blocked.value).toBe(false);
    expect(Object.keys(durable)).toEqual([]);
  });

  it('keeps the receipt available for manual confirmation after losing a printed-number reply', async () => {
    const op = useProtectedOperation('key-cards', vi.fn(), recoverCard);
    mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '断网'));
    await op.run(`/api/key-cards/${cardId}/printed-number`, { expectedVersion: 4, printedCardNumber: 'NO.000031', reason: '合成核对' }, schema, 'POST', { action: 'PRINTED_NUMBER', roomNumber: '101' });
    const key = op.pendingKey.value;
    const recovered = vi.fn(async () => undefined);
    const restored = useProtectedOperation('key-cards', recovered, recoverCard);
    await restored.reconcileOnOpen();
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(restored.pendingKey.value).toBe(key);
    expect(restored.failure.value?.kind).toBe('unknown');
    expect(restored.busy.value).toBe(false);
    mocks.request.mockResolvedValueOnce({ state: 'COMPLETED', status: 200, body: { saved: true } });
    await restored.reconcile();
    expect(mocks.request.mock.calls[1]).toEqual([`/api/reservation-operations/${key}`, expect.anything()]);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(recovered).toHaveBeenCalledWith({ saved: true });
    expect(Object.keys(durable)).toEqual([]);
  });

  it.each(['backfill', 'legacy'] as const)('seals an unrecoverable %s operation after an explicit miss', async mode => {
    let key = crypto.randomUUID() as string;
    if (mode === 'legacy') storage.set(prefix.slice(0, -1), key);
    else {
      const op = useProtectedOperation('key-cards', async () => undefined, recoverCard);
      mocks.request.mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '断网'));
      await op.run(url, { ...original, occurrence: { kind: 'BACKFILL', reason: '合成自由文本', occurredAt: '2026-12-20T00:00:00Z' } }, schema, 'POST', { action: 'RETURN', roomNumber: '101' });
      key = op.pendingKey.value!;
      expect(JSON.stringify(durable)).not.toContain('合成自由文本');
      mocks.request.mockClear();
    }
    const receiptUrl = `/api/reservation-operations/${key}`;
    const restored = useProtectedOperation('key-cards', vi.fn(), recoverCard);
    if (mode === 'legacy') {
      await restored.reconcileOnOpen();
      expect(mocks.request).not.toHaveBeenCalled();
      expect(restored.pendingKey.value).toBe(key);
    }
    const message = '上次操作没有送达，请重新办理';
    mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' }).mockRejectedValueOnce(new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', '断网'));
    await restored.reconcile();
    expect(restored.pendingKey.value).toBe(key);
    mocks.request.mockResolvedValueOnce({ state: 'NOT_FOUND' }).mockResolvedValueOnce({ state: 'COMPLETED', status: 409, body: { code: 'OPERATION_ABANDONED', message: '已放弃', requestId: 'synthetic' } });
    await restored.reconcile();
    expect(mocks.request.mock.calls.map(call => call[0])).toEqual([receiptUrl, receiptUrl + '/abandon-card', receiptUrl, receiptUrl + '/abandon-card']);
    expect(mocks.request.mock.calls[3]?.[2]).toMatchObject({ method: 'POST', idempotencyKey: key });
    expect(restored.failure.value?.message).toBe(message);
    expect(restored.blocked.value).toBe(false);
    expect(storage.size).toBe(0);
    expect(Object.keys(durable)).toEqual([]);
  });
});
