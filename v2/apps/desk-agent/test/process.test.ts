import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'tsup';
import { BridgeStore } from '../src/storage.js';
import { directory, lease } from './helpers.js';
const output = directory(), paths: string[] = [], children: ChildProcessWithoutNullStreams[] = [];
const entry = join(output, 'desk-agent.cjs');
beforeAll(async () => { await build({ config: false, entry: { 'desk-agent': fileURLToPath(new URL('../src/index.ts', import.meta.url)) }, format: ['cjs'], platform: 'node', target: 'node24', outDir: output, clean: false, sourcemap: false, splitting: false, bundle: true, removeNodeProtocol: false, noExternal: [/.*/], external: [/^node:/], outExtension: () => ({ js: '.cjs' }), metafile: true, silent: true }); });
afterEach(async () => { await Promise.all(children.splice(0).map(child => new Promise<void>(resolve => { if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; } child.once('exit', () => resolve()); child.kill('SIGKILL'); }))); for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true }); });
afterAll(() => rmSync(output, { recursive: true, force: true }));
function start(path: string) {
  const child = spawn(process.execPath, [entry, '--service-child', '--data-dir', path], { stdio: 'pipe' }); children.push(child); let stdout = ''; child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.resume();
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  return { child, exited, output: () => stdout };
}
it('DEV-01: actual CJS bundle has only node:* external modules and no external runtime package requirements', () => {
  const metadata = JSON.parse(readFileSync(join(output, 'metafile-cjs.json'), 'utf8')) as { outputs: Record<string, { imports: { path: string; external?: boolean }[] }> };
  const imports = Object.values(metadata.outputs).flatMap(item => item.imports).filter(item => item.external);
  expect(imports.some(item => item.path === 'node:sqlite')).toBe(true); expect(imports.every(item => item.path.startsWith('node:'))).toBe(true);
});
it.each(['STOP', 'EOF'])('DEV-01 DEV-05: actual unpaired child is locally READY and %s exits with durable UNKNOWN and safe logs', async mode => {
  const path = directory(); paths.push(path); const command = lease(), store = new BridgeStore(path); store.begin(command); store.close();
  const instance = start(path); await expect.poll(instance.output).toBe('READY\n');
  if (mode === 'STOP') instance.child.stdin.write('STOP\n'); else instance.child.stdin.end();
  expect(await instance.exited).toBe(0); expect(instance.output()).toBe('READY\n');
  const reopened = new BridgeStore(path); try { expect(reopened.get(command.id)?.result).toMatchObject({ outcome: 'UNKNOWN' }); expect(reopened.credentials()).toBeNull(); } finally { reopened.close(); }
  const log = readFileSync(join(path, 'logs/bridge-events.jsonl'), 'utf8'); expect(log).toContain('RECOVERED_UNKNOWN'); expect(log).toContain('STOPPED'); expect(log).not.toContain(command.id); expect(log).not.toContain('SYNTHETIC-101');
});
it('DEV-01 DEV-05: two real processes cannot both become READY; killing the lock owner releases SQLite and retains its command', async () => {
  const path = directory(); paths.push(path); const command = lease(), store = new BridgeStore(path); store.begin(command); store.close();
  const first = start(path); await expect.poll(first.output).toBe('READY\n'); const second = start(path); expect(await second.exited).toBe(1); expect(second.output()).toBe('');
  first.child.kill('SIGKILL'); await first.exited;
  const third = start(path); await expect.poll(third.output).toBe('READY\n'); third.child.stdin.end(); expect(await third.exited).toBe(0);
  const reopened = new BridgeStore(path); try { expect(reopened.get(command.id)?.result).toMatchObject({ outcome: 'UNKNOWN' }); } finally { reopened.close(); }
});

it.each(['ACTIVE', 'PENDING'] as const)('DEV-03: actual test-mode child refuses protected %s BELINE settings before any fetch', async state => {
  const path = directory(); paths.push(path);
  const store = new BridgeStore(path);
  store.beginPair({ origin: 'https://bridge.invalid', pairingCode: 's'.repeat(43), testMode: false, adapter: 'BELINE', belineTimeZone: 'Asia/Shanghai' }, '0.8.0');
  if (state === 'ACTIVE') store.completePair('00000000-0000-4000-8000-000000000001');
  store.close();
  const marker = join(path, 'fetch-observed'), preload = join(path, 'network-guard.mjs');
  writeFileSync(preload, `import { appendFileSync } from 'node:fs'; globalThis.fetch=async()=>{appendFileSync(${JSON.stringify(marker)},'FETCH');throw new Error('SYNTHETIC_NETWORK_FORBIDDEN');};`);
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, entry, state === 'ACTIVE' ? '--service-child' : '--pair', '--data-dir', path, '--test-mode'], { stdio: 'pipe' });
  children.push(child); let stdout = ''; child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.resume();
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  if (state === 'PENDING') child.stdin.end(JSON.stringify({ retry: true }) + '\n');
  expect(await exited).toBe(1); expect(stdout).toBe(''); expect(existsSync(marker)).toBe(false);
  const reopened = new BridgeStore(path); try { expect(reopened.credentials()?.state).toBe(state); } finally { reopened.close(); }
});
