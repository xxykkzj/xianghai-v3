import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, writeFile, rename, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

interface LocalCredentials {
  version: 1;
  databasePassword: string;
  marker: string;
  sessionKey: string;
  identityEncryptionKey: string;
  identityHmacKey: string;
  draftEncryptionKey: string;
}
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && info.uid !== process.getuid())) {
    throw new Error('开发凭据目录不安全，请由本机维护者核对。');
  }
  // Windows chmod cannot set owner-only permissions on an ACL.
  if (process.platform !== 'win32') await chmod(directory, 0o700);
}

export async function localCredentials(root = projectRoot): Promise<LocalCredentials> {
  const runtime = join(root, '.runtime');
  const directory = join(runtime, 'dev');
  await privateDirectory(runtime);
  await privateDirectory(directory);
  const path = join(directory, 'credentials.json');
  try {
    const info = await lstat(path);
    const hasGroupOrOtherAccess = process.platform !== 'win32' && (info.mode & 0o077) !== 0;
    if (!info.isFile() || info.isSymbolicLink() || hasGroupOrOtherAccess || (process.getuid && info.uid !== process.getuid())) {
      throw new Error('开发凭据文件必须归当前用户所有，且仅当前用户可读写。');
    }
  } catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    const credentials = { version: 1, databasePassword: randomBytes(32).toString('hex'), marker: randomBytes(32).toString('hex'), sessionKey: randomBytes(32).toString('hex') };
    await writeFile(path, `${JSON.stringify(credentials)}\n`, { mode: 0o600, flag: 'wx' });
  }
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(path, 'utf8')); }
  catch { throw new Error('开发凭据文件格式不正确；不会输出凭据内容。'); }
  if (typeof parsed !== 'object' || parsed === null || !('version' in parsed) || parsed.version !== 1 ||
    !('databasePassword' in parsed) || typeof parsed.databasePassword !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.databasePassword) ||
    !('marker' in parsed) || typeof parsed.marker !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.marker) ||
    !('sessionKey' in parsed) || typeof parsed.sessionKey !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.sessionKey)) {
    throw new Error('开发凭据文件格式不正确；不会覆盖或重建已有数据库。');
  }
  const base = { version: 1 as const, databasePassword: parsed.databasePassword, marker: parsed.marker, sessionKey: parsed.sessionKey };
  const fields = ['identityEncryptionKey', 'identityHmacKey', 'draftEncryptionKey'] as const;
  const values = parsed as Record<string, unknown>;
  if (fields.some((field) => field in values)) {
    if (!fields.every((field) => typeof values[field] === 'string' && /^[a-f0-9]{64}$/.test(values[field] as string))) throw new Error('证件保护密钥不完整；不会替换已有密钥。');
    const result = { ...base, identityEncryptionKey: values['identityEncryptionKey'] as string, identityHmacKey: values['identityHmacKey'] as string, draftEncryptionKey: values['draftEncryptionKey'] as string };
    if (new Set(Object.values(result).filter((value) => typeof value === 'string')).size !== 6) throw new Error('开发密钥必须相互独立；不会替换已有密钥。');
    return result;
  }
  // Exclusive upgrade: a second starter must not rotate freshly written protection keys.
  const lock = join(directory, 'credentials-upgrade.lock');
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error('开发凭据正在升级，请稍后重试；现有凭据与数据库均保留。'); });
  try {
    const latest: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (JSON.stringify(latest) !== JSON.stringify(parsed)) throw new Error('开发凭据已被另一进程更新，请重试。');
    const upgraded = { ...base, identityEncryptionKey: randomBytes(32).toString('hex'), identityHmacKey: randomBytes(32).toString('hex'), draftEncryptionKey: randomBytes(32).toString('hex') };
    const temporary = join(directory, `credentials-${randomBytes(12).toString('hex')}.tmp`);
    await writeFile(temporary, `${JSON.stringify(upgraded)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
    return upgraded;
  } finally { await rmdir(lock); }
}

export function composeCommand(): { command: string; prefix: string[] } {
  if (spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0) return { command: 'docker', prefix: ['compose'] };
  if (spawnSync('docker-compose', ['version'], { stdio: 'ignore' }).status === 0) return { command: 'docker-compose', prefix: [] };
  throw new Error('找不到 Docker Compose，请先安装并启动本机 Docker。');
}

export async function waitForHostReadiness(options: {
  timeoutMs?: number; pollIntervalMs?: number; fetcher?: typeof fetch;
} = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || !Number.isSafeInteger(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new Error('宿主就绪检查需要有效的超时和轮询间隔。');
  }
  const fetcher = options.fetcher ?? fetch;
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const response = await fetcher('http://127.0.0.1:5173/api/health/ready', {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(Math.max(1, Math.min(2_000, deadline - Date.now()))),
      });
      if (response.ok) {
        const body: unknown = await response.json();
        if (typeof body === 'object' && body !== null && 'status' in body && body.status === 'ok') return;
      }
    } catch { /* Internal container health does not prove the published host port is reachable. */ }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(pollIntervalMs, remaining));
  } while (Date.now() < deadline);
  throw new Error('本机网页入口 http://127.0.0.1:5173 尚未就绪，请核对端口映射；数据库卷与凭据已保留。');
}

export async function startLocalStack(): Promise<void> {
  const action = process.argv[2] ?? 'up';
  if (!['up', 'stop', 'status', 'validate'].includes(action)) throw new Error('仅支持 up、stop、status 或 validate；不会自动删除数据库卷。');
  const credentials = await localCredentials();
  const compose = composeCommand();
  const args = action === 'up' ? ['up', '--build', '--detach', '--wait', '--wait-timeout', '180']
    : action === 'stop' ? ['stop'] : action === 'validate' ? ['config', '--quiet'] : ['ps'];
  const result = spawnSync(compose.command, [...compose.prefix, '--file', join(projectRoot, 'compose.yaml'), ...args], {
    cwd: projectRoot, stdio: 'inherit',
    env: { ...process.env, V2_DEV_DATABASE_PASSWORD: credentials.databasePassword, V2_UAT_MARKER: credentials.marker, V2_DEV_SESSION_KEY: credentials.sessionKey, V2_PERSONAL_KEY_VERSION: 'local-v1', V2_IDENTITY_ENCRYPTION_KEY: credentials.identityEncryptionKey, V2_IDENTITY_HMAC_KEY: credentials.identityHmacKey, V2_DRAFT_ENCRYPTION_KEY: credentials.draftEncryptionKey },
  });
  if (result.error || result.status !== 0) throw new Error('本机合成环境未就绪，请核对 Docker 和服务状态；数据库与凭据已保留。');
  if (action === 'up') await waitForHostReadiness();
  if (action === 'up') process.stdout.write('合成数据环境已就绪：http://127.0.0.1:5173 。停止服务：node tools/dev/start.ts stop\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  startLocalStack().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : '本机开发环境启动异常。'}\n`);
    process.exitCode = 1;
  });
}
