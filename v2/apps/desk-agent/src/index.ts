import { safeLogger } from './logging.js';
import { z } from 'zod';
import { createDeviceAdapter } from './adapter-factory.js';
import { adapterFields, validateAdapterSettings } from './adapter-settings.js';
import { BridgeRuntime, PROGRAM_VERSION } from './runtime.js';
import { BridgeError, privateDirectory } from './safety.js';
import { BridgeStore } from './storage.js';
import { HttpBridgeTransport, pairPending } from './transport.js';

async function readPairInput(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let bytes = Buffer.alloc(0);
    const timeout = setTimeout(() => finish(new BridgeError('CONFIG_INVALID')), 120000);
    const finish = (error?: Error) => {
      clearTimeout(timeout); process.stdin.off('data', data); process.stdin.off('end', end); process.stdin.pause();
      if (error) reject(error); else { try { resolve(JSON.parse(bytes.toString('utf8')) as unknown); } catch { reject(new BridgeError('CONFIG_INVALID')); } }
    };
    const data = (chunk: Buffer) => { bytes = Buffer.concat([bytes, chunk]); if (bytes.length > 4096) finish(new BridgeError('CONFIG_INVALID')); else if (bytes.includes(10)) finish(); };
    const end = () => finish();
    process.stdin.on('data', data); process.stdin.once('end', end); process.stdin.resume();
  });
}
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const mode = args[0];
  const testMode = args.includes('--test-mode');
  if (!['--service-child', '--pair'].includes(mode ?? '') || args[1] !== '--data-dir' || !args[2] || args.length !== (testMode ? 4 : 3) || (testMode && args[3] !== '--test-mode')) throw new BridgeError('CONFIG_INVALID');
  process.umask(0o077);
  const directory = privateDirectory(args[2]);
  const log = safeLogger(directory);
  const store = new BridgeStore(directory);
  if (mode === '--pair') {
    try {
      const input = z.union([z.strictObject({ retry: z.literal(true) }), z.strictObject({ origin: z.string().max(2048), pairingCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/), ...adapterFields, adapter: adapterFields.adapter.default('DISABLED') })]).parse(await readPairInput());
      const pending = 'retry' in input ? store.credentials() : store.beginPair({ ...input, testMode }, PROGRAM_VERSION);
      if (pending?.state !== 'PENDING' || (pending.testMode && !testMode)) throw new BridgeError('CONFIG_INVALID');
      validateAdapterSettings(pending, testMode);
      log('PAIRING_PENDING');
      const response = await pairPending(pending, new HttpBridgeTransport(pending.origin, pending.testMode), new AbortController().signal);
      if (response.device.state !== 'ACTIVE') throw new BridgeError('PROTOCOL_INVALID');
      store.completePair(response.device.id); log('PAIRING_COMPLETE'); process.stdout.write('PAIRING_COMPLETE\n');
    } finally { store.close(); }
    return;
  }
  const credential = store.credentials();
  if (credential?.testMode && !testMode) { store.close(); throw new BridgeError('CONFIG_INVALID'); }
  const active = credential?.state === 'ACTIVE' ? credential : null;
  let adapter;
  try { adapter = createDeviceAdapter(active, testMode); } catch (error) { store.close(); throw error; }
  const runtime = new BridgeRuntime(store, active ? new HttpBridgeTransport(active.origin, active.testMode, active) : null,
    adapter, { testMode, log });
  let control = '';
  const stop = () => runtime.stop();
  const input = (data: Buffer) => { control += data.toString('utf8'); if (control.includes('STOP\n') || control.length > 64) stop(); };
  process.stdin.on('data', input); process.stdin.once('end', stop); process.once('SIGINT', stop); process.once('SIGTERM', stop); process.stdin.resume();
  try { await runtime.run(() => process.stdout.write('READY\n')); }
  finally { process.stdin.off('data', input); process.stdin.off('end', stop); process.off('SIGINT', stop); process.off('SIGTERM', stop); process.stdin.pause(); }
}
void main().then(() => process.exit(0), () => { process.stderr.write('BRIDGE_STOPPED_CHECK_LOCAL_STATE\n'); process.exit(1); });
