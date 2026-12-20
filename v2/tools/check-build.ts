import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const forbidden = [
  /(?:api\/)?mini-uat\/|x-hms-mini-uat-key|tools\/mini-uat\//,
  /@hms\/(?:simulators|uat-data)/,
  /@testcontainers\/|\btestcontainers\b/,
  /\bcreateNotificationSimulator\b|\bSIMULATED_FAILURE\b/,
  /(?:api\/)?dev\/(?:login|identities|dingtalk\/code)/,
  /\b(?:DevelopmentLogin|DevelopmentController|DevLoginController|DevIdentitiesController|DevDingTalkController|createDingTalkIdentitySimulator|createApprovalSimulator|createApprovalStreamSimulator|createWorkNotificationSimulator)\b/,
  /packages\/simulators\/|apps\/api\/src\/development/,
];

async function javascriptFiles(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('生产构建目录不允许符号链接。');
    if (entry.isDirectory()) result.push(...await javascriptFiles(path));
    else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) result.push(path);
  }
  return result;
}

export async function inspectBuildArtifacts(root: string): Promise<number> {
  const apiDirectory = join(root, 'apps/api/dist');
  const webDirectory = join(root, 'apps/web/dist');
  for (const required of ['apps/api/dist/production.js', 'apps/api/dist/worker.js', 'apps/web/dist/index.html']) {
    const info = await stat(join(root, required));
    if (!info.isFile() || info.size === 0) throw new Error(`生产构建缺少有效入口：${required}`);
  }
  const files = [...await javascriptFiles(apiDirectory), ...await javascriptFiles(webDirectory)];
  if (files.length < 3) throw new Error('生产构建没有完整的服务端和网页脚本。');
  for (const path of files) {
    const source = await readFile(path, 'utf8');
    if (forbidden.some((pattern) => pattern.test(source))) throw new Error(`生产构建含开发登录、模拟器或测试依赖：${relative(root, path)}`);
    if (path.startsWith(webDirectory) && /V2_(?:IDENTITY_ENCRYPTION_KEY|IDENTITY_HMAC_KEY|DRAFT_ENCRYPTION_KEY)|createIdentityVault|createProtectedDraftVault|createProtectedApprovalVault|decryptPersonDocument|aes-256-gcm/.test(source)) throw new Error(`网页构建含服务端个人信息保护实现：${relative(root, path)}`);
    if (path.startsWith(apiDirectory) && /(?:from\s*|import\s*\(|require\s*\()(['"])@hms\//.test(source)) {
      throw new Error(`生产构建仍依赖未打包的工作区源码：${relative(root, path)}`);
    }
  }
  return files.length;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  inspectBuildArtifacts(root).then((count) => {
    process.stdout.write(`IAM-05 生产边界检查通过：${count} 个脚本；无开发登录、模拟器或 Testcontainers。\n`);
  }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : '生产边界检查失败。'}\n`);
    process.exitCode = 1;
  });
}
