import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { HttpBridgeTransport, pairPending } from '../src/transport.js';
import { BridgeStore } from '../src/storage.js';
import { originOnly } from '../src/safety.js';
import { directory, device } from './helpers.js';
const servers: ReturnType<typeof createServer>[] = [], directories: string[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }))); for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });
async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler); servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening'); const address = server.address(); if (!address || typeof address === 'string') throw new Error('SYNTHETIC_LISTENER'); return `http://127.0.0.1:${address.port}`;
}
it('DEV-01 DEV-02: HTTPS origin only, explicit test loopback only, never userinfo/path/query/fragment', () => {
  expect(originOnly('https://bridge.invalid/', false)).toBe('https://bridge.invalid');
  expect(originOnly('http://127.0.0.1:12345', true)).toBe('http://127.0.0.1:12345');
  for (const value of ['http://127.0.0.1', 'http://localhost', 'https://user:pass@bridge.invalid', 'https://bridge.invalid/path', 'https://bridge.invalid/?secret=x', 'https://bridge.invalid/#x']) expect(() => originOnly(value, false)).toThrow('CONFIG_INVALID');
  expect(() => originOnly('http://remote.invalid', true)).toThrow('CONFIG_INVALID');
});
it('DEV-02 DEV-05: lost pair response recovers identical persisted secret/body/key across restart, accepting current server program version', async () => {
  const path = directory(); directories.push(path); const requests: { key: string | string[] | undefined; body: unknown }[] = []; const own = randomUUID();
  const origin = await serve((request, response) => { let raw = ''; request.on('data', chunk => { raw += String(chunk); }); request.on('end', () => { requests.push({ key: request.headers['idempotency-key'], body: JSON.parse(raw) as unknown }); if (requests.length === 1) { response.destroy(); return; } response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ device: device(own) })); }); });
  let store = new BridgeStore(path); const input = { origin, pairingCode: 'p'.repeat(43), testMode: true, adapter: 'DISABLED' as const };
  const pending = store.beginPair(input, '0.8.0'); await expect(pairPending(pending, new HttpBridgeTransport(origin, true), new AbortController().signal)).rejects.toThrow('TRANSPORT_FAILED'); store.close();
  store = new BridgeStore(path);
  try { const retry = store.beginPair(input, '0.8.0'); const response = await pairPending(retry, new HttpBridgeTransport(origin, true), new AbortController().signal); store.completePair(response.device.id); expect(requests).toHaveLength(2); expect(requests[0]).toEqual(requests[1]); expect(store.credentials()).toMatchObject({ state: 'ACTIVE', deviceId: own }); } finally { store.close(); }
});
it('DEV-01 DEV-02: redirect is rejected without forwarding credentials to another endpoint', async () => {
  let forwarded = 0; const other = await serve((_request, response) => { forwarded++; response.end('{}'); });
  const origin = await serve((_request, response) => { response.writeHead(307, { location: `${other}/capture` }); response.end(); });
  const transport = new HttpBridgeTransport(origin, true, { state: 'ACTIVE', origin, testMode: true, adapter: 'DISABLED', deviceId: randomUUID(), secret: 's'.repeat(43) });
  await expect(transport.request('/api/bridge/heartbeat', {}, randomUUID(), new AbortController().signal, 1000)).rejects.toThrow('TRANSPORT_FAILED'); expect(forwarded).toBe(0);
});
it('DEV-02 DEV-05: real HTTP uses Device authorization and stable idempotency; malformed, oversize and revoked responses are bounded', async () => {
  const own = randomUUID(); let mode = 'OK';
  const origin = await serve((request, response) => {
    expect(request.headers.authorization).toBe(`Device ${own}.${'s'.repeat(43)}`); expect(request.method).toBe('POST');
    if (mode === 'REVOKED') { response.writeHead(401); response.end(); return; }
    response.setHeader('content-type', mode === 'HTML' ? 'text/html' : 'application/json');
    response.end(mode === 'BIG' ? JSON.stringify('x'.repeat(256 * 1024)) : mode === 'BAD' ? '{' : '{"accepted":true}');
  });
  const transport = new HttpBridgeTransport(origin, true, { state: 'ACTIVE', origin, testMode: true, adapter: 'DISABLED', deviceId: own, secret: 's'.repeat(43) });
  const request = () => transport.request(`/api/bridge/commands/${randomUUID()}/result`, {}, randomUUID(), new AbortController().signal, 1000);
  expect(await request()).toEqual({ accepted: true });
  for (const value of ['BIG', 'BAD', 'HTML']) { mode = value; await expect(request()).rejects.toThrow('PROTOCOL_INVALID'); }
  mode = 'REVOKED'; await expect(request()).rejects.toThrow('REVOKED');
});
it('DEV-01 DEV-05: transport timeout and service abort settle without exposing server text', async () => {
  const origin = await serve(() => {}), transport = new HttpBridgeTransport(origin, true);
  await expect(transport.request('/api/bridge/pair', {}, randomUUID(), new AbortController().signal, 20)).rejects.toThrow('TRANSPORT_TIMEOUT');
  const controller = new AbortController(); const pending = transport.request('/api/bridge/pair', {}, randomUUID(), controller.signal, 1000); controller.abort(); await expect(pending).rejects.toThrow('STOPPED');
});
