import { chmod, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { miniUatCredentials } from './mini-uat/local.js';
import { configureMiniUat } from './configure-mini-uat.js';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(credentials = true) {
  const root = await mkdtemp(join(tmpdir(), 'hms-mini-config-test-')); roots.push(root);
  const directory = join(root, 'apps/miniprogram'); await mkdir(directory, { recursive: true });
  if (credentials) await miniUatCredentials(root);
  return { root, directory, file: join(directory, 'project.private.config.json') };
}
describe('OPS-05 IAM-05 local native UAT configuration', () => {
  it('preserves the local test AppID and settings while using only the UAT key', async () => {
    const { root, file } = await fixture();
    await writeFile(file, JSON.stringify({ appid: 'synthetic-test-app', setting: { es6: true }, custom: { keep: true } }));
    await configureMiniUat(root, '127.0.0.1');
    const content = await readFile(file, 'utf8'), value = JSON.parse(content), credentials = await miniUatCredentials(root, false);
    expect(value).toMatchObject({ appid: 'synthetic-test-app', miniprogramRoot: 'dist-uat/', setting: { es6: true, urlCheck: false }, custom: { keep: true }, hmsUat: { baseUrl: 'http://127.0.0.1:4325', uatKey: credentials.uatKey } });
    for (const [key, secret] of Object.entries(credentials)) if (typeof secret === 'string' && key !== 'uatKey') expect(content).not.toContain(secret);
  });
  // Windows ACLs do not expose owner-only permissions as mode 0600.
  it.skipIf(process.platform === 'win32')('replaces an existing config with mode 0600', async () => {
    const { root, file } = await fixture();
    await writeFile(file, '{}');
    await configureMiniUat(root, '127.0.0.1');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
  it('creates a tourist placeholder and can be repeated without changing existing credentials', async () => {
    const { root, file } = await fixture(); const before = await miniUatCredentials(root, false);
    await configureMiniUat(root, '127.0.0.1'); await configureMiniUat(root, '127.0.0.1');
    expect(JSON.parse(await readFile(file, 'utf8')).appid).toBe('touristappid');
    expect(await miniUatCredentials(root, false)).toEqual(before);
  });
  it('rejects public, wildcard, foreign LAN and production settings before any private write', async () => {
    const { root, file } = await fixture();
    for (const host of ['0.0.0.0', '8.8.8.8', 'example.com', '192.168.254.253', '127.0.0.1/path', '::1']) {
      await expect(configureMiniUat(root, host, { localAddresses: ['127.0.0.1', '::1'] })).rejects.toThrow('MINI_UAT_LISTENER_REJECTED');
    }
    await expect(configureMiniUat(root, '127.0.0.1', { environment: 'production' })).rejects.toThrow('MINI_UAT_MODE_REQUIRED');
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('requires existing credentials instead of inventing a key for an existing environment', async () => {
    const { root, file } = await fixture(false);
    await expect(configureMiniUat(root, '127.0.0.1')).rejects.toThrow('MINI_UAT_CREDENTIALS_MISSING');
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('rejects invalid private JSON without overwriting it or exposing its text', async () => {
    const { root, file } = await fixture();
    for (const content of ['synthetic secret malformed', '[]', '{"setting":[]}', '{"hmsUat":"invalid"}']) {
      await writeFile(file, content);
      await expect(configureMiniUat(root, '127.0.0.1')).rejects.toThrow('MINI_UAT_PRIVATE_CONFIG_INVALID');
      expect(await readFile(file, 'utf8')).toBe(content);
    }
  });
  // Windows file symlinks require privileges that test runners may lack.
  it.skipIf(process.platform === 'win32')('rejects a symlink to another private config and leaves the target unchanged', async () => {
    const { root, file } = await fixture(); const target = join(root, 'untouched.json');
    await writeFile(target, '{"appid":"synthetic-keep"}'); await symlink(target, file);
    await expect(configureMiniUat(root, '127.0.0.1')).rejects.toThrow('MINI_UAT_PRIVATE_CONFIG_REJECTED');
    expect(await readFile(target, 'utf8')).toBe('{"appid":"synthetic-keep"}');
  });
  // Windows chmod cannot grant group/world write access via POSIX mode bits.
  it.skipIf(process.platform === 'win32')('rejects a group/world writable private config before copying a key', async () => {
    const { root, file } = await fixture(); await writeFile(file, '{}'); await chmod(file, 0o666);
    await expect(configureMiniUat(root, '127.0.0.1')).rejects.toThrow('MINI_UAT_PRIVATE_CONFIG_REJECTED');
    expect(await readFile(file, 'utf8')).toBe('{}');
  });
  it('rejects a redirected project directory before copying the key', async () => {
    const { root, directory } = await fixture(); const elsewhere = await mkdtemp(join(tmpdir(), 'hms-mini-target-test-')); roots.push(elsewhere);
    await rm(directory, { recursive: true });
    await symlink(elsewhere, directory, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(configureMiniUat(root, '127.0.0.1')).rejects.toThrow('MINI_UAT_PROJECT_DIRECTORY_REJECTED');
    await expect(stat(join(elsewhere, 'project.private.config.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
