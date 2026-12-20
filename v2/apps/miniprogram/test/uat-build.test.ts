import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
it('IAM-05 UAT and default native packages are isolated; default output has no code issuer, key or LAN exception', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'hms-mini-build-test-'));
  const key = '9c'.repeat(32);
  try {
    const config = path.join(folder, 'synthetic-private.json');
    await writeFile(config, JSON.stringify({ appid: 'synthetic-not-a-real-appid', hmsUat: { baseUrl: 'http://192.168.8.12:4325', uatKey: key } }));
    const uat = path.join(folder, 'uat'), production = path.join(folder, 'production');
    const uatResult = await exec(process.execPath, ['build.mjs', '--uat', '--config', config, '--test-output', uat], { cwd: root });
    expect(uatResult.stdout + uatResult.stderr).not.toContain(key);
    expect(uatResult.stdout + uatResult.stderr).not.toContain('synthetic-not-a-real-appid');
    const uatManifest: unknown = JSON.parse(await readFile(path.join(uat, 'build-check.json'), 'utf8'));
    expect(uatManifest).toMatchObject({ profile: 'synthetic-local-uat', officialNativeCompilation: false });
    const uatCode = await readFile(path.join(uat, 'app.js'), 'utf8');
    expect(uatCode.includes('/api/mini-uat/code')).toBe(true); expect(uatCode.includes(key)).toBe(true); expect(uatCode.includes('synthetic-not-a-real-appid')).toBe(false);
    await exec(process.execPath, ['build.mjs', '--test-output', production], { cwd: root, env: { ...process.env, V2_MINI_API_BASE_URL: 'https://synthetic.example.test' } });
    const manifest: unknown = JSON.parse(await readFile(path.join(production, 'build-check.json'), 'utf8'));
    expect(manifest).toMatchObject({ profile: 'production', officialNativeCompilation: false });
    for (const file of ['app.js', 'pages/login/index.js', 'pages/bind/index.js', 'pages/pending-role/index.js', 'pages/tasks/index.js', 'pages/task-detail/index.js']) {
      const code = await readFile(path.join(production, file), 'utf8');
      for (const forbidden of ['/api/mini-uat', 'x-hms-mini-uat-key', 'hms:mini-uat:installation', '192.168.', 'UAT 配置无效', key, 'synthetic-not-a-real-appid']) expect(code.includes(forbidden), `Unexpected synthetic fragment in ${file}`).toBe(false);
    }
  } finally { await rm(folder, { recursive: true, force: true }); }
});
it('IAM-05 default build refuses a private UAT config flag before reading or echoing it', async () => {
  await expect(exec(process.execPath, ['build.mjs', '--config', '/nonexistent-do-not-read-private-config'], { cwd: root })).rejects.toMatchObject({ code: 1 });
});

it('IAM-05 native builder refuses arbitrary clean output directories', async () => {
  await expect(exec(process.execPath, ['build.mjs', '--test-output', '/private/tmp'], { cwd: root })).rejects.toMatchObject({ code: 1 });
});

it.each([false, true])('IAM-05 native builder rejects a non-placeholder public AppID before bundling (uat=%s)', async uat => {
  const folder = await mkdtemp(path.join(tmpdir(), 'hms-mini-build-test-'));
  const syntheticAppId = 'synthetic-private-id-must-not-be-public';
  try {
    await mkdir(path.join(folder, 'src/uat'), { recursive: true });
    await copyFile(path.join(root, 'build.mjs'), path.join(folder, 'build.mjs'));
    await copyFile(path.join(root, 'src/uat/config.ts'), path.join(folder, 'src/uat/config.ts'));
    await symlink(path.resolve(root, '../../node_modules'), path.join(folder, 'node_modules'), 'dir');
    await writeFile(path.join(folder, 'project.config.json'), JSON.stringify({ appid: syntheticAppId }));
    let error: unknown;
    try { await exec(process.execPath, ['build.mjs', ...(uat ? ['--uat'] : [])], { cwd: folder }); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ code: 1, stderr: expect.stringContaining('公共小程序 AppID 必须保留占位值') });
    if (error && typeof error === 'object' && 'stderr' in error) expect(String(error.stderr).includes(syntheticAppId)).toBe(false);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

it('HK-04 native WXML expressions contain operators rather than HTML entities', async () => {
  for (const page of ['login', 'bind', 'pending-role', 'tasks', 'task-detail']) {
    const template = await readFile(path.join(root, 'src/pages', page, 'index.wxml'), 'utf8');
    for (const expression of template.matchAll(/{{([\s\S]*?)}}/g)) expect(expression[1], `${page} expression`).not.toMatch(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/i);
  }
});
