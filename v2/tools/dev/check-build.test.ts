import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectBuildArtifacts } from '../check-build.js';

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'hms-build-boundary-')); temporary.push(root);
  await mkdir(join(root, 'apps/api/dist'), { recursive: true });
  await mkdir(join(root, 'apps/web/dist/assets'), { recursive: true });
  await writeFile(join(root, 'apps/api/dist/production.js'), 'export const production = true;');
  await writeFile(join(root, 'apps/api/dist/worker.js'), 'export const worker = true;');
  await writeFile(join(root, 'apps/web/dist/index.html'), '<script src="assets/app.js"></script>');
  await writeFile(join(root, 'apps/web/dist/assets/app.js'), 'console.info("正式入口");');
  return root;
}
describe('IAM-05 production artifact boundary', () => {
  it('accepts independently built production entries', async () => {
    expect(await inspectBuildArtifacts(await fixture())).toBe(3);
  });
  it.each(['fetch("/api/dev/login")', 'const createNotificationSimulator = () => 1;', 'import "@testcontainers/postgresql";', 'import { x } from "@hms/db";'])(
    'rejects a contaminated production artifact: %s', async (source) => {
      const root = await fixture(); await writeFile(join(root, 'apps/api/dist/production.js'), source);
      await expect(inspectBuildArtifacts(root)).rejects.toThrow();
    },
  );
  it('fails when the production worker has not been built', async () => {
    const root = await fixture(); await rm(join(root, 'apps/api/dist/worker.js'));
    await expect(inspectBuildArtifacts(root)).rejects.toThrow();
  });
});

it.each(['process.env.V2_IDENTITY_ENCRYPTION_KEY', 'createProtectedDraftVault()', 'createIdentityVault()'])(
  'IDC-04 INV-K: browser artifact cannot contain server-only identity implementation: %s', async (source) => {
    const root = await fixture(); await writeFile(join(root, 'apps/web/dist/assets/app.js'), source);
    await expect(inspectBuildArtifacts(root)).rejects.toThrow('网页构建含服务端个人信息保护实现');
  },
);

it.each(['fetch("/api/mini-uat/code")', 'const header = "x-hms-mini-uat-key";', 'import "../../tools/mini-uat/server.js";'])(
  'IAM-05 HK-02: rejects native UAT setup in a production artifact: %s', async (source) => {
    const root = await fixture(); await writeFile(join(root, 'apps/api/dist/production.js'), source);
    await expect(inspectBuildArtifacts(root)).rejects.toThrow();
  },
);

it.each(['fetch("/api/dev/dingtalk/code")', 'const createDingTalkIdentitySimulator = () => 1;', 'const createApprovalStreamSimulator = () => 1;'])(
 'IAM-05: rejects M6 synthetic identities or transports in production: %s', async(source)=>{
  const root=await fixture();await writeFile(join(root,'apps/api/dist/production.js'),source);
  await expect(inspectBuildArtifacts(root)).rejects.toThrow();
 });
it('APR-05 IDC-04: browser cannot bundle the protected approval vault', async()=>{
 const root=await fixture();await writeFile(join(root,'apps/web/dist/assets/app.js'),'createProtectedApprovalVault()');
 await expect(inspectBuildArtifacts(root)).rejects.toThrow('网页构建含服务端个人信息保护实现');
});
