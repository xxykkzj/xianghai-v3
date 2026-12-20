import { randomUUID } from 'node:crypto';
import { afterAll, expect, inject, it } from 'vitest';
import { createDatabase } from '@hms/db';
import { importSyntheticData, seedSyntheticInventory, seedSyntheticStaff } from '../../src/index.js';

const databaseUrl = inject('databaseUrl');
const handle = createDatabase(databaseUrl);
afterAll(async () => { await handle.destroy(); });

it('OPS-05 refuses UAT importing to the integration test database, leaving its marker unchanged', async () => {
  const before = await handle.db.selectFrom('environment_marker').selectAll().execute();
  await expect(importSyntheticData({ connectionString: databaseUrl, markerToken: randomUUID(), mode: 'scenario' })).rejects.toThrow('DATABASE_TARGET_REJECTED');
  expect(await handle.db.selectFrom('environment_marker').selectAll().execute()).toEqual(before);
});

it('OPS-05 synthetic test seeding refuses an existing staff record and never overwrites it', async () => {
  const id = randomUUID();
  await handle.db.insertInto('staff').values({ id, name: '合成已有员工', status: 'DISABLED', dingtalk_user_id: null }).execute();
  try {
    await expect(seedSyntheticStaff(handle.db)).rejects.toThrow('SYNTHETIC_STAFF_NOT_EMPTY');
    const record = await handle.db.selectFrom('staff').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(record.name).toBe('合成已有员工');
    expect(record.status).toBe('DISABLED');
  } finally { await handle.db.deleteFrom('staff').where('id', '=', id).execute(); }
});


it('OPS-05 INV-01 synthetic inventory seeding refuses existing data without overwriting it', async () => {
  const id = randomUUID();
  await handle.db.insertInto('building').values({ id, name: `合成已有楼栋${id}`, key_mode: 'NONE' }).execute();
  try {
    await expect(seedSyntheticInventory(handle.db)).rejects.toThrow('SYNTHETIC_INVENTORY_NOT_EMPTY');
    const record = await handle.db.selectFrom('building').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(record.name).toBe(`合成已有楼栋${id}`);
    expect(record.key_mode).toBe('NONE');
  } finally { await handle.db.deleteFrom('building').where('id', '=', id).execute(); }
});
