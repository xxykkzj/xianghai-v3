import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getConstructionPlans } from 'pg-boss';
import { expect, it } from 'vitest';
import { migrationsDirectory } from '../src/migrate.js';

it('OPS-02 reviewed pg-boss migration matches the pinned generator without nested transaction control', async () => {
  const generated = getConstructionPlans('m0_jobs').replace(/^\s*BEGIN;\s*/u, '').replace(/\s*COMMIT;\s*$/u, '');
  const committed = await readFile(join(migrationsDirectory, '0002_pg_boss.sql'), 'utf8');
  const checkedOutSql = process.platform === 'win32' ? committed.replace(/\r\n/gu, '\n') : committed;
  expect(checkedOutSql.replace(/^--[^\n]*\n/gu, '').trim()).toBe(generated.trim());
});
