// DEV-01/02 disposable Windows acceptance server. Never shipped in the production bundle.
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- Standalone acceptance fixture uses only Node built-ins. */
const { createServer } = require('node:http');
const { createHash } = require('node:crypto');
const { writeFileSync, renameSync } = require('node:fs');
const { join } = require('node:path');
const directory = process.argv[2];
if (!directory) process.exit(2);
const id = '00000000-0000-4000-8000-000000000011';
const commandId = '00000000-0000-4000-8000-000000000012';
const device = { id, deskId: '00000000-0000-4000-8000-000000000013', version: 1, state: 'ACTIVE', programVersion: '0.8.1', lastSeenAt: null, online: true, adapterState: 'READY', createdAt: '2026-10-03T00:00:00Z', revokedAt: null };
const stats = { pairs: 0, stablePair: false, heartbeats: 0, claims: 0, results: 0, authenticated: true, stableResult: true };
let secret, pairDigest, resultDigest, claimed = false;
const hash = value => createHash('sha256').update(value).digest('hex');
const save = () => { writeFileSync(join(directory, 'stats.next.json'), JSON.stringify(stats)); renameSync(join(directory, 'stats.next.json'), join(directory, 'stats.json')); };
const server = createServer((request, response) => {
  let raw = ''; request.on('data', chunk => { raw += chunk; if (raw.length > 32768) request.destroy(); });
  request.on('end', () => {
    let body; try { body = JSON.parse(raw); } catch { response.writeHead(400); response.end(); return; }
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/bridge/pair') {
      stats.pairs++;
      const digest = hash(String(request.headers['idempotency-key']) + raw);
      if (stats.pairs === 1) { secret = body.clientSecret; pairDigest = digest; save(); response.destroy(); return; }
      stats.stablePair = digest === pairDigest;
      save(); if (!stats.stablePair) { response.writeHead(409); response.end('{}'); return; }
      response.end(JSON.stringify({ device })); return;
    }
    if (request.headers.authorization !== `Device ${id}.${secret}`) { stats.authenticated = false; save(); response.writeHead(401); response.end('{}'); return; }
    if (request.url === '/api/bridge/heartbeat') { stats.heartbeats++; save(); response.end(JSON.stringify({ device })); return; }
    if (request.url === '/api/bridge/commands/claim') {
      stats.claims++; const command = claimed ? null : { id: commandId, payload: { kind: 'READ' }, claimedAt: new Date().toISOString(), unknownAfter: new Date(Date.now() + 360000).toISOString() }; claimed = true; save(); response.end(JSON.stringify({ command })); return;
    }
    if (request.url === `/api/bridge/commands/${commandId}/result`) {
      stats.results++; const digest = hash(String(request.headers['idempotency-key']) + raw);
      if (resultDigest && resultDigest !== digest) stats.stableResult = false; resultDigest = digest;
      if (body.kind !== 'READ' || body.outcome !== 'FAILED' || body.errorCode !== 'NO_CARD') stats.stableResult = false;
      save(); response.end('{"accepted":true}'); return;
    }
    response.writeHead(404); response.end('{}');
  });
});
server.listen(0, '127.0.0.1', () => { save(); writeFileSync(join(directory, 'origin.json'), JSON.stringify({ origin: `http://127.0.0.1:${server.address().port}` })); });
process.stdin.resume(); process.stdin.on('end', () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
