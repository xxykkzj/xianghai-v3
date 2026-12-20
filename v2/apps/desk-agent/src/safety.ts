import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export class BridgeError extends Error {
  constructor(readonly code: 'CONFIG_INVALID' | 'STORAGE_UNAVAILABLE' | 'SCHEMA_UNSUPPORTED' | 'PROTOCOL_INVALID' | 'TRANSPORT_FAILED' | 'TRANSPORT_TIMEOUT' | 'HTTP_REJECTED' | 'REVOKED' | 'STOPPED' | 'PAIRING_EXISTS', readonly status = 0) { super(code); }
}
export function originOnly(input: string, testMode: boolean): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new BridgeError('CONFIG_INVALID'); }
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(testMode && url.protocol === 'http:' && loopback))) throw new BridgeError('CONFIG_INVALID');
  return url.origin;
}
export function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export function privateDirectory(input: string): string {
  if (!isAbsolute(input)) throw new BridgeError('CONFIG_INVALID');
  const directory = resolve(input);
  let current = directory;
  for (;;) {
    try { if (lstatSync(current).isSymbolicLink()) throw new BridgeError('CONFIG_INVALID'); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Windows host enforces protected DACLs; POSIX tests additionally refuse group/other access.
  if (process.platform !== 'win32' && (lstatSync(directory).mode & 0o077) !== 0) throw new BridgeError('CONFIG_INVALID');
  return realpathSync(directory);
}
export function privateFile(directory: string, filename: string): string {
  const path = join(directory, filename);
  try { const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new BridgeError('CONFIG_INVALID'); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
  return path;
}
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolvePromise => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolvePromise(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}
