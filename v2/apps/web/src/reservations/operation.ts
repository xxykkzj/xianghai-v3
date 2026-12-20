import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue';
import { ApiErrorSchema, CardBatchResponseSchema, IdSchema, OperationReceiptSchema, RecordCardReturnSchema, ReturnCardsSchema, StayOperationResponseSchema, type ReturnCards } from '@hms/contracts';
import { request, RequestFailure, toFailure, type Schema } from '../api';
import { useSession } from '../stores/session';

type PendingCard = {
  action: 'RETURN' | 'VOID' | 'LOST' | 'PRINTED_NUMBER';
  roomNumber: string;
  replay?: { cardId: string; expectedVersion: number };
};
export type WriteMethod = 'POST' | 'PUT' | 'PATCH';
type LedgerReturnContext = { recipientName: string; departureRoomLabels: string[] };
type LedgerReturnReplay = { batchId: string; body: ReturnCards; context?: LedgerReturnContext | undefined };
type LedgerReturnRefusal = Pick<RequestFailure, 'code' | 'message' | 'requestId'>;
type PendingRecovery = PendingCard | { action: 'CONFIRM_RISK' }
  | { action: 'LEDGER'; replay?: LedgerReturnReplay; refusal?: LedgerReturnRefusal };
type PendingRequest = { url: string; body: unknown; schema: Schema<unknown>; method: WriteMethod };
function cardSummary(value: string | null): Partial<PendingRecovery> | null {
  try { return JSON.parse(value ?? 'null') as Partial<PendingRecovery> | null; }
  catch { return null; }
}
function cardReplay(value: string | null, recoverLedger?: boolean): PendingRequest | null {
  try {
    const summary = cardSummary(value);
    if (recoverLedger && summary?.action === 'LEDGER' && summary.replay) {
      const batchId = IdSchema.parse(summary.replay.batchId);
      return { url: `/api/card-batches/${batchId}/returns`, method: 'POST',
        body: ReturnCardsSchema.parse(summary.replay.body), schema: CardBatchResponseSchema };
    }
    if (summary?.action !== 'RETURN' || !summary.replay) return null;
    const { replay } = summary;
    const cardId = IdSchema.parse(replay.cardId);
    const body = RecordCardReturnSchema.parse({ expectedVersion: replay.expectedVersion, occurrence: { kind: 'NOW' }, confirmedReturned: true });
    return { url: `/api/key-cards/${cardId}/record-return`, method: 'POST', body, schema: StayOperationResponseSchema };
  } catch { return null; }
}

export function useProtectedOperation(scope: string, recovered: (body: unknown) => Promise<void>, receiptOptions?: { url?: (key: string) => string; schema?: Schema<{ state: 'NOT_FOUND' } | { state: 'COMPLETED'; status: number; body: unknown }>; allowReentry?: (url: string, method: WriteMethod) => boolean; recoverCard?: boolean; recoverLedger?: boolean }) {
  const session = useSession();
  const storageKey = `hms:reservation-operation:${session.session?.staff.id}:${scope}`;
  const cardPrefix = storageKey + ':';
  const recoverLedger = receiptOptions?.recoverLedger;
  const recoverCard = receiptOptions?.recoverCard || recoverLedger;
  const pendingKey = ref<string | null>(null);
  const failure = shallowRef<RequestFailure | null>(null);
  const busy = ref(false);
  const success = ref('');
  const receiptMissing = ref(false);
  const awaitingAcknowledgement = ref(false);
  let alive = true;
  const sessionEpoch = session.epoch;
  const active = () => alive && session.epoch === sessionEpoch;
  const canReenterRequest = computed(() => active() && !!receiptOptions?.allowReentry && receiptMissing.value && pendingKey.value !== null && !busy.value);
  const blocked = computed(() => !active() || busy.value || (pendingKey.value !== null && !canReenterRequest.value) || failure.value?.code === 'RECOVERY_UNAVAILABLE');
  const canReenterDraft = computed(() => !recoverCard && active() && receiptMissing.value && pendingKey.value !== null && !busy.value);
  let inMemory: PendingRequest | null = null;
  let persistedCardKey: string | null = null;
  if (getCurrentScope()) onScopeDispose(() => { alive = false; inMemory = null; });
  function showLedgerRefusal(replay: LedgerReturnReplay, refusal: LedgerReturnRefusal, storageIssue = '') {
    const batch = replay.context ? `领卡人：${replay.context.recipientName}` : `批次编号：${replay.batchId}`;
    const rooms = replay.body.confirmDeparture
      ? replay.context?.departureRoomLabels.join('、') || '旧记录未保存房号'
      : '无';
    awaitingAcknowledgement.value = true;
    failure.value = new RequestFailure('rejected', refusal.code,
      `上次收卡未完成。${batch} · 本次收回 ${replay.body.count} 张 · 离店房间：${rooms}。${refusal.message}${storageIssue}`,
      refusal.requestId, 409);
  }
  function readPending() {
    let value = sessionStorage.getItem(storageKey);
    if (recoverCard && value === null) {
      // Each tab writes its own key so simultaneous submissions cannot overwrite a pending record.
      persistedCardKey = Object.keys(localStorage).find(key => key.startsWith(cardPrefix)) ?? null;
      value = persistedCardKey?.slice(cardPrefix.length) ?? null;
    }
    if (value !== null) {
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new Error('Invalid operation');
      pendingKey.value = value;
      const summary = recoverLedger && persistedCardKey ? cardSummary(localStorage.getItem(persistedCardKey)) : null;
      if (summary?.action === 'LEDGER' && summary.replay && summary.refusal) {
        showLedgerRefusal(summary.replay, summary.refusal);
        return;
      }
      failure.value ??= new RequestFailure('unknown', 'OUTCOME_UNKNOWN', recoverCard ? '上次房卡操作尚未确认，请核对原操作。' : '上次提交结果尚未确认。名单原文没有存入浏览器，请先核对服务端回执。');
    }
  }
  try { readPending(); } catch {
    failure.value = new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '无法读取操作核对编号。请保留本机资料并联系管理员核对。');
  }
  function clear() {
    try {
      if (persistedCardKey) localStorage.removeItem(persistedCardKey);
      else sessionStorage.removeItem(storageKey);
      persistedCardKey = null; pendingKey.value = null; inMemory = null; receiptMissing.value = false;
      awaitingAcknowledgement.value = false;
    }
    catch { throw new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '服务器结果已确认，但本机核对编号无法清理。请保留编号并联系管理员。'); }
  }
  async function accept(body: unknown) {
    clear();
    try { await recovered(body); }
    catch { failure.value = new RequestFailure('rejected', 'REFRESH_FAILED', '提交已经确认，重新读取资料失败，请刷新核对最新记录。'); }
  }
  function nextCard() {
    if (!recoverCard || pendingKey.value || !active()) return;
    try { readPending(); }
    catch { failure.value = new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '无法读取操作核对编号。请保留本机资料并联系管理员核对。'); }
  }
  async function rejected(error: unknown, definitiveWrite = true, ledgerReplay?: LedgerReturnReplay) {
    const originalFailure = toFailure(error);
    if (ledgerReplay && persistedCardKey && definitiveWrite && originalFailure.kind === 'rejected' && originalFailure.httpStatus === 409
      && !['IDEMPOTENCY_CONFLICT', 'OPERATION_ABANDONED'].includes(originalFailure.code)) {
      const { code, message, requestId } = originalFailure;
      const refusal = { code, message, requestId };
      let storageIssue = '';
      try {
        const stored = localStorage.getItem(persistedCardKey);
        if (stored !== null) localStorage.setItem(persistedCardKey, JSON.stringify({ ...cardSummary(stored), refusal }));
      } catch { storageIssue = ' 本机未能保存拒绝结果，请在此页核对。'; }
      inMemory = null;
      showLedgerRefusal(ledgerReplay, refusal, storageIssue);
      return;
    }
    failure.value = originalFailure.code === 'OPERATION_ABANDONED' && definitiveWrite
      ? new RequestFailure('rejected', originalFailure.code, '上次操作没有送达，请重新办理', originalFailure.requestId, originalFailure.httpStatus)
      : originalFailure;
    // A conflicting re-entry must recover the original receipt, never replay the changed body.
    if (failure.value.code === 'IDEMPOTENCY_CONFLICT') { inMemory = null; receiptMissing.value = false; }
    if (failure.value.code === 'IDEMPOTENCY_CONFLICT' || (!definitiveWrite && ![401, 403].includes(failure.value.httpStatus ?? 0) && failure.value.code !== 'RECOVERY_UNAVAILABLE')) {
      const original = failure.value;
      failure.value = new RequestFailure('unknown', original.code, '尚未确认原操作结果，请继续核对原编号。' + original.message, original.requestId, original.httpStatus, original.details);
    }
    if (failure.value.kind === 'rejected' && ![401, 403].includes(failure.value.httpStatus ?? 0) && failure.value.code !== 'RECOVERY_UNAVAILABLE') {
      try { clear(); } catch (storageError: unknown) { failure.value = toFailure(storageError); }
    }
    if ([401, 403].includes(failure.value.httpStatus ?? 0)) await session.refresh();
  }
  async function send(ledgerReplay?: LedgerReturnReplay) {
    if (!active() || !inMemory || !pendingKey.value || busy.value) return;
    const csrfToken = session.session?.csrfToken;
    if (!csrfToken) { failure.value = new RequestFailure('rejected', 'AUTH_REQUIRED', '请重新登录后核对原操作。'); return; }
    busy.value = true; failure.value = null; success.value = '';
    try {
      const result = await request(inMemory.url, inMemory.schema, { method: inMemory.method, body: inMemory.body, csrfToken, idempotencyKey: pendingKey.value });
      if (active()) await accept(result);
    } catch (error: unknown) { if (active()) await rejected(error, true, ledgerReplay); }
    finally { busy.value = false; nextCard(); }
  }
  async function run(url: string, body: unknown, schema: Schema<unknown>, method: WriteMethod = 'POST',
    card?: PendingCard | ({ action: 'LEDGER' } & LedgerReturnContext), resumeKey?: string) {
    nextCard();
    if (blocked.value) return;
    if (pendingKey.value) {
      if (!canReenterRequest.value || !receiptOptions?.allowReentry?.(url, method)) return;
    } else {
      const key = resumeKey ?? crypto.randomUUID();
      try {
        if (recoverCard && (card || resumeKey || recoverLedger)) {
          const name = cardPrefix + key;
          let summary: PendingRecovery | undefined = resumeKey ? { action: 'CONFIRM_RISK' } : card?.action === 'LEDGER' ? undefined : card;
          if (recoverLedger && !resumeKey) {
            // 登记内容可能含个人资料，本机只留收卡重发和核对所需的信息。
            const batchId = IdSchema.safeParse(/^\/api\/card-batches\/([^/]+)\/returns$/.exec(url)?.[1]);
            const returned = method === 'POST' && batchId.success && ReturnCardsSchema.safeParse(body);
            const context = card?.action === 'LEDGER' ? { recipientName: card.recipientName, departureRoomLabels: card.departureRoomLabels } : undefined;
            summary = { action: 'LEDGER', ...(returned && returned.success ? { replay: { batchId: batchId.data, body: returned.data, context } } : {}) };
          }
          localStorage.setItem(name, JSON.stringify({ ...summary, at: new Date().toISOString() }));
          persistedCardKey = name;
        } else sessionStorage.setItem(storageKey, key);
      }
      catch { failure.value = new RequestFailure('rejected', 'RECOVERY_STORAGE_FULL', '浏览器无法保存核对编号，尚未提交。请恢复浏览器存储后再试。'); return; }
      pendingKey.value = key;
    }
    receiptMissing.value = false;
    inMemory = { url, body: JSON.parse(JSON.stringify(body)) as unknown, schema, method };
    const key = pendingKey.value;
    await send();
    return key;
  }
  async function reconcile() {
    if (!active() || !pendingKey.value || busy.value || awaitingAcknowledgement.value) return;
    if (inMemory && !persistedCardKey) { await send(); return; }
    busy.value = true; failure.value = null; receiptMissing.value = false;
    try {
      const key = pendingKey.value;
      const url = receiptOptions?.url?.(key) ?? `/api/reservation-operations/${key}`;
      const schema = receiptOptions?.schema ?? OperationReceiptSchema;
      const summary = persistedCardKey ? localStorage.getItem(persistedCardKey) : null;
      const stored = cardSummary(summary);
      const ledgerReplay = recoverLedger && stored?.action === 'LEDGER' ? stored.replay : undefined;
      if (ledgerReplay && stored?.action === 'LEDGER' && stored.refusal) {
        showLedgerRefusal(ledgerReplay, stored.refusal);
        return;
      }
      let receipt = await request(url, schema);
      if (!active()) return;
      const receiptError = receipt.state === 'COMPLETED' && receipt.status === 409 ? ApiErrorSchema.safeParse(receipt.body) : null;
      // The initial risk refusal can still be promoted by the original confirmation.
      const provisionalRisk = (stored?.action === 'CONFIRM_RISK' || (recoverLedger && !inMemory)) && receiptError?.success
        && ['CARD_RISK_CONFIRMATION_REQUIRED', 'CARD_RISK_CONFIRMATION_STALE'].includes(receiptError.data.code);
      if (recoverCard && (receipt.state === 'NOT_FOUND' || provisionalRisk)) {
        inMemory ??= cardReplay(summary, recoverLedger);
        if (inMemory) { busy.value = false; await send(ledgerReplay); return; }
        const csrfToken = session.session?.csrfToken;
        if (!csrfToken) throw new RequestFailure('rejected', 'AUTH_REQUIRED', '请重新登录后核对原操作。', undefined, 401);
        receipt = await request(url + '/abandon-card', schema, { method: 'POST', body: {}, csrfToken, idempotencyKey: key });
        if (!active()) return;
      }
      if (receipt.state === 'NOT_FOUND') {
        receiptMissing.value = true;
        failure.value = new RequestFailure('unknown', 'OUTCOME_UNKNOWN', '尚未找到处理回执，不能判定原操作未执行。请稍后再核对；名单草稿可重新读取服务端已保存版本。');
        return;
      }
      if (receipt.status >= 400) {
        const error = ApiErrorSchema.parse(receipt.body);
        await rejected(new RequestFailure(receipt.status >= 500 ? 'unknown' : 'rejected', error.code, error.message,
          error.requestId, receipt.status, error.details), true, ledgerReplay);
        return;
      }
      await accept(receipt.body);
    } catch (error: unknown) { if (active()) await rejected(error, false); }
    finally { busy.value = false; nextCard(); }
  }
  async function reconcileOnOpen() {
    if (recoverLedger) {
      while (pendingKey.value && !busy.value) {
        const key = pendingKey.value;
        await reconcile();
        if (pendingKey.value === key) break;
      }
      return;
    }
    if (!persistedCardKey) return;
    try {
      const action = cardSummary(localStorage.getItem(persistedCardKey))?.action;
      if (action !== 'RETURN' && action !== 'VOID' && action !== 'LOST' && action !== 'CONFIRM_RISK') return;
    }
    catch { return; }
    await reconcile();
  }
  async function acknowledge() {
    if (!active() || busy.value || !awaitingAcknowledgement.value) return;
    try { clear(); }
    catch (error: unknown) {
      const original = failure.value!;
      const message = toFailure(error).message;
      if (!original.message.endsWith(message)) {
        failure.value = new RequestFailure('rejected', original.code, `${original.message} ${message}`, original.requestId, 409);
      }
      return;
    }
    failure.value = null;
    nextCard();
    await reconcileOnOpen();
  }
  async function retryDraft(url: string, body: unknown, schema: Schema<unknown>) {
    if (!active() || !canReenterDraft.value || !/^\/api\/(?:reservation-drafts|approval-correction-drafts)\/[a-f\d-]{36}$/.test(url)) return;
    inMemory = { url, body: JSON.parse(JSON.stringify(body)) as unknown, schema, method: 'PUT' };
    receiptMissing.value = false;
    await send();
  }
  return { pendingKey, failure, busy, blocked, success, canReenterDraft, canReenterRequest, awaitingAcknowledgement,
    run, reconcile, reconcileOnOpen, acknowledge, retryDraft };
}
