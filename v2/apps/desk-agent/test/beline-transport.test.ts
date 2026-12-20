import { afterEach, expect, it, vi } from 'vitest';
import { BelineHttpTransport, type BelineOperation } from '../src/beline-transport.js';
const signal = () => new AbortController().signal;
const envelope = (code = 0) => ({ code, message: 'SYNTHETIC_VENDOR_TEXT', detail: { opaque: 'SYNTHETIC_UNDECODED' } });
const reply = (body: unknown = envelope()) => new Response(JSON.stringify(body), { status: 200 });
const fetchStub = (implementation: typeof fetch) => vi.fn(implementation);
afterEach(() => { vi.useRealTimers(); });

it.each([
  ['ISSUE', '/lock/api/hotel/key/issue', { door_id: 'SYNTHETIC & 01', amount: '2' }],
  ['READ', '/lock/api/hotel/key/check', {}],
  ['DISABLE', '/lock/api/hotel/key/disable', {}],
  ['CHECKOUT', '/lock/api/hotel/checkout', { door_id: 'SYNTHETIC-01' }],
] as const)('DEV-03: unregistered %s transport uses only the fixed URL and POST form, including empty forms', async (operation, path, fields) => {
  const fetcher = fetchStub(async () => reply()), transport = new BelineHttpTransport(fetcher);
  expect(await transport.request(operation, fields, signal())).toEqual({ kind: 'UNINTERPRETED', httpStatus: 200, envelope: envelope() });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe('http://127.0.0.1:18884/betech' + path);
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
});

it.each([0, 16, 17, 18, 29])('DEV-03: vendor code %s remains uninterpreted and does not discard opaque detail', async code => {
  const body = { ...envelope(code), detail: { syntheticPartialObservation: ['SYNTHETIC_A', 'SYNTHETIC_B'] } };
  const transport = new BelineHttpTransport(fetchStub(async () => reply(body)));
  const result = await transport.request('ISSUE', {}, signal());
  expect(result).toEqual({ kind: 'UNINTERPRETED', httpStatus: 200, envelope: body });
  expect(result).not.toHaveProperty('outcome'); expect(result).not.toHaveProperty('cards');
});

it('DEV-03: only confirmed outer fields are accepted; malformed JSON and fields never leak vendor text in errors', async () => {
  for (const body of [null, [], { ...envelope(), code: '0' }, { ...envelope(), code: 0.5 }, { code: 0, detail: null }, { code: -1, message: 'SYNTHETIC_VENDOR_SECRET' }]) {
    await expect(new BelineHttpTransport(fetchStub(async () => reply(body))).request('READ', {}, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID', message: 'PROTOCOL_INVALID' });
  }
  await expect(new BelineHttpTransport(fetchStub(async () => new Response('SYNTHETIC_INVALID_JSON'))).request('READ', {}, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID', message: 'PROTOCOL_INVALID' });
});

it('DEV-03: unsupported operations, invalid form values and oversized forms are rejected before fetch', async () => {
  const fetcher = fetchStub(async () => reply()), transport = new BelineHttpTransport(fetcher);
  await expect(transport.request('UNCONFIRMED' as BelineOperation, {}, signal())).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
  await expect(transport.request('ISSUE', { amount: 2 as unknown as string }, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' });
  await expect(transport.request('ISSUE', { synthetic: 'x'.repeat(128 * 1024) }, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' });
  expect(fetcher).not.toHaveBeenCalled();
});

it('DEV-03: redirect and HTTP failure never retry or follow another endpoint', async () => {
  for (const status of [301, 302, 307, 308, 500]) {
    const fetcher = fetchStub(async () => new Response(status < 400 ? JSON.stringify(envelope()) : 'SYNTHETIC_ERROR_BODY', { status, headers: { location: 'https://example.invalid/forbidden' } }));
    await expect(new BelineHttpTransport(fetcher).request('CHECKOUT', {}, signal())).rejects.toMatchObject({ code: 'HTTP_REJECTED', status });
    expect(fetcher).toHaveBeenCalledTimes(1); expect(fetcher.mock.calls[0]![1]?.redirect).toBe('error');
  }
  const fetcher = fetchStub(async () => { throw new Error('SYNTHETIC_SOCKET_SECRET'); });
  await expect(new BelineHttpTransport(fetcher).request('ISSUE', {}, signal())).rejects.toMatchObject({ code: 'TRANSPORT_FAILED', message: 'TRANSPORT_FAILED' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('DEV-03: advertised and streaming response bytes are bounded and cancelled without retaining the raw body', async () => {
  const advertisedCancel = vi.fn(), streamedCancel = vi.fn();
  const advertised = new ReadableStream<Uint8Array>({ cancel: advertisedCancel });
  await expect(new BelineHttpTransport(fetchStub(async () => new Response(advertised, { headers: { 'content-length': String(256 * 1024 + 1) } }))).request('READ', {}, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' });
  expect(advertisedCancel).toHaveBeenCalledTimes(1);
  const streamed = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(256 * 1024 + 1)); }, cancel: streamedCancel });
  await expect(new BelineHttpTransport(fetchStub(async () => new Response(streamed))).request('READ', {}, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' });
  expect(streamedCancel).toHaveBeenCalledTimes(1);
});

it('DEV-03: the total 300 second deadline includes fetch and a stalled response stream', async () => {
  vi.useFakeTimers(); const cancelled = vi.fn(); let passedSignal: AbortSignal | undefined;
  const fetcher = fetchStub(async (_url, init) => { passedSignal = init?.signal ?? undefined; await new Promise<void>(resolve => setTimeout(resolve, 200000)); return new Response(new ReadableStream<Uint8Array>({ cancel: cancelled })); });
  const pending = new BelineHttpTransport(fetcher).request('ISSUE', {}, signal());
  const observed = pending.then(value => value, (error: unknown) => error);
  await vi.advanceTimersByTimeAsync(299999); expect(cancelled).not.toHaveBeenCalled(); expect(passedSignal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1); expect(await observed).toMatchObject({ code: 'TRANSPORT_TIMEOUT', message: 'TRANSPORT_TIMEOUT' });
  expect(cancelled).toHaveBeenCalledTimes(1); expect(passedSignal?.aborted).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1);
});

it('DEV-03: caller cancellation stops before fetch or cancels a pending stream without another request', async () => {
  const aborted = new AbortController(); aborted.abort(); const idle = fetchStub(async () => reply());
  await expect(new BelineHttpTransport(idle).request('READ', {}, aborted.signal)).rejects.toMatchObject({ code: 'STOPPED' }); expect(idle).not.toHaveBeenCalled();
  const stop = new AbortController(), cancelled = vi.fn();
  let opened!: () => void; const ready = new Promise<void>(resolve => { opened = resolve; });
  const fetcher = fetchStub(async () => new Response(new ReadableStream<Uint8Array>({ start() { opened(); }, cancel: cancelled })));
  const pending = new BelineHttpTransport(fetcher).request('READ', {}, stop.signal); const observed = pending.then(value => value, (error: unknown) => error);
  await ready; stop.abort(); expect(await observed).toMatchObject({ code: 'STOPPED' }); expect(fetcher).toHaveBeenCalledTimes(1); expect(cancelled).toHaveBeenCalledTimes(1);
});

it('DEV-03: the deadline aborts a pending fetch before any response and never retries', async () => {
  vi.useFakeTimers(); let receivedSignal: AbortSignal | undefined;
  const fetcher = fetchStub((_url, init) => new Promise<Response>((_resolve, reject) => {
    receivedSignal = init?.signal ?? undefined;
    receivedSignal?.addEventListener('abort', () => reject(new Error('SYNTHETIC_NETWORK_ABORT')), { once: true });
  }));
  const observed = new BelineHttpTransport(fetcher).request('ISSUE', {}, signal()).then(value => value, (error: unknown) => error);
  await vi.advanceTimersByTimeAsync(300000);
  expect(await observed).toMatchObject({ code: 'TRANSPORT_TIMEOUT', message: 'TRANSPORT_TIMEOUT' });
  expect(receivedSignal?.aborted).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1);
});

it('DEV-03: caller abort during pending fetch is STOPPED and clears the deadline timer', async () => {
  vi.useFakeTimers(); const stop = new AbortController(); let receivedSignal: AbortSignal | undefined;
  const fetcher = fetchStub((_url, init) => new Promise<Response>((_resolve, reject) => {
    receivedSignal = init?.signal ?? undefined;
    receivedSignal?.addEventListener('abort', () => reject(new Error('SYNTHETIC_NETWORK_ABORT')), { once: true });
  }));
  const observed = new BelineHttpTransport(fetcher).request('DISABLE', {}, stop.signal).then(value => value, (error: unknown) => error);
  stop.abort(); expect(await observed).toMatchObject({ code: 'STOPPED', message: 'STOPPED' });
  expect(receivedSignal?.aborted).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
});

it('DEV-03: success strips unconfirmed outer fields, keeps detail opaque, and releases its timer', async () => {
  vi.useFakeTimers(); const body = { ...envelope(), unconfirmedField: 'SYNTHETIC_PRIVATE' };
  const fetcher = fetchStub(async () => reply(body));
  expect(await new BelineHttpTransport(fetcher).request('READ', {}, signal())).toEqual({ kind: 'UNINTERPRETED', httpStatus: 200, envelope: envelope() });
  expect(vi.getTimerCount()).toBe(0); expect(fetcher).toHaveBeenCalledTimes(1);
});

it('DEV-03: invalid byte encoding and dishonest length metadata fail without exposing raw data', async () => {
  const invalidUtf8 = new Uint8Array([123, 34, 120, 34, 58, 34, 255, 34, 125]);
  await expect(new BelineHttpTransport(fetchStub(async () => new Response(invalidUtf8))).request('READ', {}, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID', message: 'PROTOCOL_INVALID' });
  await expect(new BelineHttpTransport(fetchStub(async () => new Response('{}', { headers: { 'content-length': 'invalid' } }))).request('READ', {}, signal())).rejects.toMatchObject({ code: 'PROTOCOL_INVALID', message: 'PROTOCOL_INVALID' });
});

it('DEV-03 KEY-04: a nonredirect HTTP error with a valid envelope retains possible partial facts as uninterpreted', async () => {
  const body = { ...envelope(29), detail: { syntheticPartialObservation: ['SYNTHETIC_WRITTEN_CARD'] } };
  const fetcher = fetchStub(async () => new Response(JSON.stringify(body), { status: 500 }));
  expect(await new BelineHttpTransport(fetcher).request('ISSUE', {}, signal())).toEqual({ kind: 'UNINTERPRETED', httpStatus: 500, envelope: body });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('DEV-03 documented data alias retains one-card vendor facts', async()=>{
 const body={code:0,message:'synthetic',data:{card_id:'0000Ab-合成',card_no:123}};
 expect(await new BelineHttpTransport(fetchStub(async()=>reply(body))).request('ISSUE',{},signal())).toEqual({kind:'UNINTERPRETED',httpStatus:200,envelope:body});
});
it('DEV-03 documented checkout code and message require no business body', async()=>{
 const body={code:0,message:'synthetic'};
 expect(await new BelineHttpTransport(fetchStub(async()=>reply(body))).request('CHECKOUT',{},signal())).toEqual({kind:'UNINTERPRETED',httpStatus:200,envelope:body});
});
it('DEV-03 documented conflicting data and detail remain available for conservative reconciliation', async()=>{
 const body={code:2,message:'synthetic',data:[{card_id:'synthetic-A',card_no:1}],detail:[{card_id:'synthetic-B',card_no:2}]};
 expect(await new BelineHttpTransport(fetchStub(async()=>reply(body))).request('ISSUE',{},signal())).toEqual({kind:'UNINTERPRETED',httpStatus:200,envelope:body});
});
