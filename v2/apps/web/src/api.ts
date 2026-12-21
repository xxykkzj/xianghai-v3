import { ApiErrorSchema } from '@hms/contracts';

export type FailureKind = 'rejected' | 'unknown';
export class RequestFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly httpStatus?: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RequestFailure';
  }
}

type PasswordRequiredHandler = () => void;
let capturePasswordRequired: () => PasswordRequiredHandler | undefined = () => undefined;

export function onPasswordRequired(capture: typeof capturePasswordRequired) {
  capturePasswordRequired = capture;
}

export function readRequestFailure() {
  const notifyPasswordRequired = capturePasswordRequired();
  return (status: number, value: unknown, fallback: RequestFailure): RequestFailure => {
    const error = ApiErrorSchema.safeParse(value);
    if (!error.success) return fallback;
    if (error.data.code === 'ACCOUNT_PASSWORD_REQUIRED') notifyPasswordRequired?.();
    // A server error may follow a committed write; only an explicit 4xx is a refusal.
    return new RequestFailure(status >= 500 ? 'unknown' : 'rejected', error.data.code, error.data.message, error.data.requestId, status, error.data.details);
  };
}

export type Schema<T> = { parse(value: unknown): T };
interface RequestOptions {
  signal?: AbortSignal;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  body?: unknown;
  csrfToken?: string;
  idempotencyKey?: string;
}

export async function request<T>(url: string, schema: Schema<T>, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const readFailure = readRequestFailure();
  const headers = new Headers({ Accept: 'application/json' });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.csrfToken) headers.set('x-csrf-token', options.csrfToken);
  if (options.idempotencyKey) headers.set('idempotency-key', options.idempotencyKey);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15_000);
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  try {
    const response = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const value: unknown = await response.json();
    if (!response.ok) throw readFailure(response.status, value,
      new RequestFailure('unknown', 'RESPONSE_UNRECOGNIZED', '未能确认服务器的处理结果。请核对后再继续。', undefined, response.status));
    try {
      return schema.parse(value);
    } catch {
      throw new RequestFailure('unknown', 'RESPONSE_UNRECOGNIZED', '服务器返回的结果不完整，请核对后再继续。');
    }
  } catch (error: unknown) {
    if (options.signal?.aborted) throw new DOMException('读取已被新的选择替代', 'AbortError');
    if (error instanceof RequestFailure) throw error;
    throw new RequestFailure('unknown', 'CONNECTION_INTERRUPTED', method === 'GET'
      ? '连接中断，暂时无法读取最新资料。请重新读取。'
      : '连接中断，提交可能已经处理。请用原请求核对，勿重复建立新请求。');
  } finally {
    window.clearTimeout(timeout);
  }
}

export function toFailure(error: unknown): RequestFailure {
  return error instanceof RequestFailure ? error : new RequestFailure('unknown', 'RESULT_UNCONFIRMED', '暂时无法确认结果，请重新核对。');
}
