import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localCredentials, waitForHostReadiness } from './start.js';

// Readiness deadlines must measure the requested polling delays, not CI scheduling load.
const readinessClock = vi.hoisted(() => ({ now: 0, delays: [] as number[] }));
vi.mock('node:timers/promises', () => ({
  setTimeout: async (milliseconds: number) => { readinessClock.delays.push(milliseconds); readinessClock.now += milliseconds; },
}));

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function root() { const path = await mkdtemp(join(tmpdir(), 'hms-dev-credentials-')); temporary.push(path); return path; }
describe('OPS-05 local synthetic stack credentials', () => {
  it('creates independent secrets and reuses them', async () => {
    const directory = await root(); const first = await localCredentials(directory);
    expect(first.databasePassword).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set([first.databasePassword, first.marker, first.sessionKey]).size).toBe(3);
    expect(await localCredentials(directory)).toEqual(first);
  });
  it('IDC-04 RES-07: upgrades old private credentials without rotating the database, marker or session secret', async () => {
    const directory = await root(); const current = await localCredentials(directory);
    const path = join(directory, '.runtime/dev/credentials.json');
    const legacy = { version: 1, databasePassword: current.databasePassword, marker: current.marker, sessionKey: current.sessionKey };
    await writeFile(path, JSON.stringify(legacy));
    const upgraded = await localCredentials(directory);
    expect(upgraded).toMatchObject(legacy);
    const secrets = upgraded as unknown as Record<string, string>;
    for (const key of ['identityEncryptionKey', 'identityHmacKey', 'draftEncryptionKey']) expect(secrets[key]).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set([upgraded.databasePassword, upgraded.marker, upgraded.sessionKey, secrets['identityEncryptionKey'], secrets['identityHmacKey'], secrets['draftEncryptionKey']]).size).toBe(6);
    expect(await localCredentials(directory)).toEqual(upgraded);
  });
  // Windows ACLs cannot be checked with POSIX group/other permission bits.
  it.skipIf(process.platform === 'win32')('creates and upgrades credentials with owner-only permissions', async () => {
    const directory = await root();
    const { version, databasePassword, marker, sessionKey } = await localCredentials(directory);
    const path = join(directory, '.runtime/dev/credentials.json');
    expect((await stat(path)).mode & 0o077).toBe(0);
    await writeFile(path, JSON.stringify({ version, databasePassword, marker, sessionKey }));
    await localCredentials(directory);
    expect((await stat(path)).mode & 0o077).toBe(0);
  });
  it('does not replace corrupted credentials', async () => {
    const directory = await root(); await localCredentials(directory);
    const path = join(directory, '.runtime/dev/credentials.json');
    await writeFile(path, '{}');
    await expect(localCredentials(directory)).rejects.toThrow('格式不正确');
    expect(await readFile(path, 'utf8')).toBe('{}');
  });
  // Windows chmod cannot make a file group-readable as a distinct permission.
  it.skipIf(process.platform === 'win32')('refuses group-readable secrets', async () => {
    const directory = await root(); await localCredentials(directory);
    const path = join(directory, '.runtime/dev/credentials.json');
    await chmod(path, 0o644);
    await expect(localCredentials(directory)).rejects.toThrow('仅当前用户');
  });
});

describe('OPS-04 host readiness after healthy Compose containers', () => {
  beforeEach(() => {
    readinessClock.now = 0; readinessClock.delays = [];
    vi.spyOn(Date, 'now').mockImplementation(() => readinessClock.now);
  });
  afterEach(() => { vi.restoreAllMocks(); });
  it('does not report success when the internal container is healthy but the published host port refuses connections', async () => {
    const attempts: number[] = [];
    const fetcher: typeof fetch = async () => { attempts.push(Date.now()); throw new Error('ECONNREFUSED'); };
    await expect(waitForHostReadiness({ timeoutMs: 30, pollIntervalMs: 5, fetcher }))
      .rejects.toThrow('本机网页入口');
    expect(attempts).toEqual([0, 5, 10, 15, 20, 25]);
    expect(readinessClock.delays).toEqual([5, 5, 5, 5, 5, 5]);
    expect(readinessClock.now).toBe(30);
  });
  it('checks the user-visible host URL and waits until its API readiness response is valid', async () => {
    let calls = 0;
    const addresses: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      addresses.push(String(input)); calls += 1;
      return calls === 1 ? new Response('not ready', { status: 503 })
        : new Response(JSON.stringify({ status: 'ok' }), { headers: { 'content-type': 'application/json' } });
    };
    await waitForHostReadiness({ timeoutMs: 100, pollIntervalMs: 1, fetcher });
    expect(addresses).toEqual(['http://127.0.0.1:5173/api/health/ready', 'http://127.0.0.1:5173/api/health/ready']);
    expect(readinessClock.delays).toEqual([1]);
    expect(readinessClock.now).toBe(1);
  });
  it('does not accept an unrelated page merely returning HTTP 200', async () => {
    const attempts: number[] = [];
    const fetcher: typeof fetch = async () => { attempts.push(Date.now()); return new Response('<html>another service</html>'); };
    await expect(waitForHostReadiness({ timeoutMs: 30, pollIntervalMs: 5, fetcher }))
      .rejects.toThrow('数据库卷与凭据已保留');
    expect(attempts).toEqual([0, 5, 10, 15, 20, 25]);
    expect(readinessClock.delays).toEqual([5, 5, 5, 5, 5, 5]);
    expect(readinessClock.now).toBe(30);
  });
});
