import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('OPS-04 OPS-05 UAT CLI refuses invalid targets with a fixed diagnostic and no connection detail', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'scenario', '--initialize-environment'], {
    encoding: 'utf8', env: { ...process.env, V2_UAT_DATABASE_URL: 'postgres://synthetic:private-probe@127.0.0.1:1/ordinary_database', V2_UAT_MARKER: 'synthetic-marker-at-least-24-characters' },
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('SYNTHETIC_CLI_FAILED: 请核对合成模式、专用 UAT 空库、迁移和环境标记。\n');
  expect(result.stderr).not.toContain('private-probe');
});
