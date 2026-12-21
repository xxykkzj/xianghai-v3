import { sql } from 'kysely';
import { ApprovalStreamStatusSchema, type ApprovalStreamStatus } from '@hms/contracts';
import type { ApprovalStreamConnection, ApprovalStreamProvider } from '@hms/contracts/server';
import { ProviderFailure } from '@hms/providers';
import type { Runtime } from './runtime.js';
import { requireApprovals } from './approval-common.js';
import { acceptApprovalEvent } from './approval-processing.js';

export const missingStreamReport = '未收到后台服务的近期状态';

function failureReason(error: unknown, connected: boolean) {
 // 上游错误可含应用密钥或 WebSocket 票据，只输出本地固定文案。
 if (error instanceof ProviderFailure) {
  switch (error.code) {
   case 'PROVIDER_TIMEOUT': return '钉钉响应超时，请检查网络';
   case 'PROVIDER_HTTP_FAILED': return '无法打开钉钉网关，请检查网络、应用凭据和 Stream 权限';
   case 'PROVIDER_STREAM_INVALID': return '事件格式异常，请检查审批事件订阅';
   case 'PROVIDER_STREAM_ACK_EXPIRED': return '事件确认超时';
   case 'PROVIDER_STREAM_CLOSED': return '钉钉已断开连接';
   case 'PROVIDER_RESPONSE_INVALID':
   case 'PROVIDER_URL_INVALID': return '钉钉网关响应异常';
  }
 }
 return connected ? '审批事件处理或确认失败' : '无法连接钉钉网关';
}

export async function readStreamStatus(db: Runtime['db'], scopeId?: string, since?: Date): Promise<ApprovalStreamStatus> {
 if (!scopeId) return { state: 'UNCONFIGURED', reason: null, lastEventAt: null };
 const { rows: [row] } = await sql<{
  connected: boolean; failure_reason: string | null; last_event_at: Date | null; fresh: boolean;
 }>`select connected, failure_reason, last_event_at,
     reported_at > clock_timestamp() - interval '45 seconds' and reported_at >= ${since ?? new Date(0)} as fresh
    from approval_stream_status where scope_id = ${scopeId}`.execute(db);
 const connected = row?.fresh && row.connected;
 return ApprovalStreamStatusSchema.parse({
  state: connected ? 'CONNECTED' : 'FAILED',
  reason: connected ? null : row?.fresh ? row.failure_reason ?? '连接已断开' : missingStreamReport,
  lastEventAt: row?.last_event_at?.toISOString() ?? null,
 });
}

export function startApprovalStream(runtime: Runtime, options: { provider?: ApprovalStreamProvider; reconnectDelayMs?: number } = {}) {
 const config = requireApprovals(runtime), provider = options.provider ?? config.stream;
 if (!provider) throw new Error('APPROVAL_STREAM_NOT_CONFIGURED');
 const delay = options.reconnectDelayMs ?? 1000;
 if (!Number.isInteger(delay) || delay < 10 || delay > 30000) throw new Error('APPROVAL_STREAM_DELAY_INVALID');
 const abort = new AbortController();
 let connection: ApprovalStreamConnection | undefined, connected = false, reconnects = 0, accepted = 0, acknowledged = 0;
 let lastError: string | null = null, reason: string | null = null, received: Date | null = null;
 let reporting = Promise.resolve();
 function report() {
  // 串行上报，避免旧心跳覆盖断线状态。监控故障不能影响事件确认。
  const update = sql`insert into approval_stream_status(scope_id, connected, failure_reason, last_event_at)
   values (${config.scopeId}, ${connected}, ${reason}, ${received})
   on conflict(scope_id) do update set connected = excluded.connected, failure_reason = excluded.failure_reason,
    last_event_at = greatest(approval_stream_status.last_event_at, excluded.last_event_at), reported_at = clock_timestamp()`;
  reporting = reporting.then(async () => { await update.execute(runtime.db); })
   .catch(() => runtime.log({ level: 'error', code: 'APPROVAL_STREAM_STATUS_FAILED' }));
  return reporting;
 }
 async function sleep(ms: number) {
  if (abort.signal.aborted) return;
  await new Promise<void>(resolve => {
   const finish = () => { clearTimeout(timer); abort.signal.removeEventListener('abort', finish); resolve(); };
   const timer = setTimeout(finish, ms);
   abort.signal.addEventListener('abort', finish, { once: true });
  });
 }
 const done = (async () => {
  let failures = 0;
  const heartbeat = setInterval(() => { if (connected || reason) void report(); }, 15000);
  try {
   while (!abort.signal.aborted) {
    try {
     connection = await provider.connect({ scopeId: config.scopeId, signal: abort.signal });
     if (abort.signal.aborted) break;
     connected = true;
     reason = lastError = null;
     void report();
     for await (const delivery of connection.events) {
      if (abort.signal.aborted) break;
      received = new Date();
      void report();
      // 仅在加密收件或忽略决定提交后确认，允许钉钉安全重送。
      await acceptApprovalEvent(runtime, delivery.event);
      accepted++;
      if (abort.signal.aborted) break;
      await delivery.ack();
      acknowledged++;
      failures = 0;
     }
     reason = '钉钉已断开连接';
    } catch (error) {
     if (!abort.signal.aborted) {
      reason = failureReason(error, connected);
      lastError = 'APPROVAL_STREAM_RETRY';
      failures = Math.min(failures + 1, 5);
     }
    } finally {
     connected = false;
     if (abort.signal.aborted) reason = '后台服务已停止';
     void report();
     try { await connection?.close(); } catch { lastError = 'APPROVAL_STREAM_RETRY'; }
     connection = undefined;
    }
    if (!abort.signal.aborted) {
     reconnects++;
     await sleep(Math.min(delay * 2 ** failures, 30000));
    }
   }
  } finally {
   clearInterval(heartbeat);
   await reporting;
  }
 })();
 return {
  async stop() { abort.abort(); try { await connection?.close(); } finally { await done; } },
  status() { return { connected, reconnects, accepted, acknowledged, lastError, stopped: abort.signal.aborted }; },
 };
}
