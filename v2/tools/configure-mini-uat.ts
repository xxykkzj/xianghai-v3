import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertMiniUatConfiguration } from './mini-uat/config.js';
import { miniUatCredentials } from './mini-uat/local.js';
function missing(error: unknown): boolean { return error instanceof Error && 'code' in error && error.code === 'ENOENT'; }
function object(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
async function snapshot(path: string): Promise<{ contents: string; identity: string } | null> {
  let info; try { info = await lstat(path); } catch (error) { if (missing(error)) return null; throw error; }
  // Windows ACLs cannot be inferred from Node's group/world mode bits.
  const writableByOthers = process.platform !== 'win32' && (info.mode & 0o022) !== 0;
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || writableByOthers || info.size > 65536 || (process.getuid && info.uid !== process.getuid())) throw new Error('MINI_UAT_PRIVATE_CONFIG_REJECTED');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await file.stat();
    if (opened.ino !== info.ino || opened.dev !== info.dev || opened.size > 65536) throw new Error('MINI_UAT_PRIVATE_CONFIG_REJECTED');
    return { contents: await file.readFile('utf8'), identity: `${opened.dev}:${opened.ino}:${opened.size}:${opened.mtimeMs}:${opened.ctimeMs}` };
  } finally { await file.close(); }
}
export async function configureMiniUat(root: string, host: string, options: { localAddresses?: readonly string[]; environment?: string } = {}): Promise<void> {
  if ((options.environment ?? process.env['NODE_ENV']) === 'production') throw new Error('MINI_UAT_MODE_REQUIRED');
  if (host === '::1') throw new Error('MINI_UAT_LISTENER_REJECTED');
  const project = join(root, 'apps/miniprogram');
  if (await realpath(project) !== join(await realpath(root), 'apps/miniprogram')) throw new Error('MINI_UAT_PROJECT_DIRECTORY_REJECTED');
  const credentials = await miniUatCredentials(root, false);
  assertMiniUatConfiguration({ mode: 'synthetic-mini-uat', host, uatKey: credentials.uatKey, markerToken: credentials.marker, developmentKey: credentials.developmentKey }, options.localAddresses, options.environment);
  const path = join(project, 'project.private.config.json'), before = await snapshot(path);
  let value: unknown = {};
  try { if (before) value = JSON.parse(before.contents); } catch { throw new Error('MINI_UAT_PRIVATE_CONFIG_INVALID'); }
  if (!object(value) || (value['setting'] !== undefined && !object(value['setting'])) || (value['hmsUat'] !== undefined && !object(value['hmsUat']))) throw new Error('MINI_UAT_PRIVATE_CONFIG_INVALID');
  const configured = { ...value, appid: value['appid'] ?? 'touristappid', miniprogramRoot: 'dist-uat/', setting: { ...(object(value['setting']) ? value['setting'] : {}), urlCheck: false }, hmsUat: { baseUrl: `http://${host}:4325`, uatKey: credentials.uatKey } };
  const temporary = join(project, `.mini-uat-${randomUUID()}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(`${JSON.stringify(configured, null, 2)}\n`); await file.sync(); await file.close();
    // Refuse a config changed by the developer tool while we were preparing it.
    const latest = await snapshot(path);
    if (latest?.identity !== before?.identity || latest?.contents !== before?.contents) throw new Error('MINI_UAT_PRIVATE_CONFIG_CHANGED');
    await rename(temporary, path);
  } finally { await file.close().catch(() => undefined); await unlink(temporary).catch(error => { if (!missing(error)) throw error; }); }
}
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] !== undefined && !args[0].startsWith('--host='))) throw new Error('MINI_UAT_ARGUMENTS_INVALID');
  const host = args[0]?.slice(7) ?? '127.0.0.1';
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  await configureMiniUat(root, host);
  process.stdout.write('本机小程序 UAT 配置已更新，已有 AppID 和其他设置保留。测试 AppID 请只在 project.private.config.json 内填写；随后运行 pnpm --filter @hms/miniprogram build:uat。\n');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch((error: unknown) => {
  const code = error instanceof Error && /^MINI_UAT_[A-Z_]+$/.test(error.message) ? error.message : 'MINI_UAT_CONFIGURE_FAILED';
  process.stderr.write(`${code}：本机配置未完成；请先启动独立 UAT，再核对局域网地址和私有配置。\n`); process.exitCode = 1;
});
