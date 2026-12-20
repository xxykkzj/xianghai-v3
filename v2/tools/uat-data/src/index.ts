import { emptySyntheticInventory, syntheticInventory, writeSyntheticInventory } from './inventory.js';
export { seedSyntheticInventory, syntheticInventory } from './inventory.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { createDatabase, initializeEnvironment, markerDigest, migrate, type Database, type StaffRole } from '@hms/db';
import { assertActualDatabase, assertDatabaseName, assertEmptyDatabase, inspectDatabaseUrl } from '@hms/db/safety';

export type SyntheticMode = 'empty' | 'scenario' | 'team';
export const syntheticStaff: ReadonlyArray<{ id: string; name: string; roles: readonly StaffRole[] }> = [
  { id: '00000000-0000-4000-8000-000000000001', name: '合成管理员', roles: ['ADMIN'] },
  { id: '00000000-0000-4000-8000-000000000002', name: '合成前台', roles: ['FRONT_DESK'] },
  { id: '00000000-0000-4000-8000-000000000003', name: '合成保洁', roles: ['HOUSEKEEPING'] },
  { id: '00000000-0000-4000-8000-000000000004', name: '合成待授权', roles: [] },
];

export function generateDataset(mode: SyntheticMode) {
  if (!['empty', 'scenario', 'team'].includes(mode)) throw new Error('SYNTHETIC_MODE_INVALID');
  return {
    label: '合成数据', mode,
    staff: mode === 'empty' ? [] : syntheticStaff.map((staff) => ({ ...staff, roles: [...staff.roles] })),
    inventory: mode === 'empty' ? emptySyntheticInventory() : structuredClone(syntheticInventory),
    deferredMilestones: ['M2', 'M3', 'M4'],
    note: 'M1 提供 48 间合成客房、108 张床和 3 间布草间；未伪造住宿与清扫事实，团队住宿随 M4 扩展。',
  };
}

async function writeStaff(db: Kysely<Database>, mode: SyntheticMode): Promise<number> {
  const dataset = generateDataset(mode);
  for (const staff of dataset.staff) {
    await db.insertInto('staff').values({ id: staff.id, name: staff.name, status: 'ACTIVE', dingtalk_user_id: null }).execute();
    for (const role of staff.roles) {
      await db.insertInto('staff_role').values({ staff_id: staff.id, role }).execute();
    }
  }
  return dataset.staff.length;
}

// This helper is for a runner which has already verified an isolated empty TEST database.
// The public CLI below additionally enforces the separate UAT name, marker and emptiness boundary.
export async function seedSyntheticStaff(db: Kysely<Database>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const marker = await trx.selectFrom('environment_marker').select('purpose').where('singleton', '=', true).executeTakeFirst();
    if (marker?.purpose !== 'TEST') throw new Error('SYNTHETIC_TEST_MARKER_REQUIRED');
    await sql`LOCK TABLE staff, staff_role IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
    if (await trx.selectFrom('staff').select('id').executeTakeFirst()) throw new Error('SYNTHETIC_STAFF_NOT_EMPTY');
    await writeStaff(trx, 'scenario');
    await trx.insertInto('audit_event').values({ actor_id: null, action: 'SYNTHETIC_TEST_SEED', entity_type: 'environment',
      entity_id: 'TEST', before_after: { staffCount: syntheticStaff.length }, request_id: randomUUID() }).execute();
  });
}

export async function importSyntheticData(options: { connectionString: string; markerToken: string; mode: SyntheticMode }) {
  const expected = inspectDatabaseUrl(options.connectionString, 'uat');
  const digest = markerDigest(options.markerToken);
  const handle = createDatabase(options.connectionString);
  try {
    return await handle.db.transaction().execute(async (trx) => {
      const actual = await sql<{ name: string }>`SELECT current_database() AS name`.execute(trx);
      const name = actual.rows[0]?.name;
      if (name !== expected.database) throw new Error('DATABASE_TARGET_REJECTED');
      assertDatabaseName(name, 'uat');
      const marker = await trx.selectFrom('environment_marker').selectAll().where('singleton', '=', true).forUpdate().executeTakeFirst();
      if (!marker || marker.purpose !== 'UAT' || marker.token_hash.length !== digest.length ||
        !timingSafeEqual(Buffer.from(marker.token_hash), Buffer.from(digest))) {
        throw new Error('UAT_MARKER_REQUIRED: 缺少或不匹配的可信 UAT 环境标记');
      }
      const schemas = await sql<{ nspname: string }>`SELECT nspname FROM pg_catalog.pg_namespace
        WHERE nspname <> 'information_schema' AND nspname !~ '^pg_' AND nspname NOT IN ('public','m0_jobs')`.execute(trx);
      if (schemas.rows.length !== 0) throw new Error('UAT_UNKNOWN_SCHEMA: 拒绝向存在未知 schema 的库导入');
      const tables = await sql<{ schema_name: string; table_name: string }>`
        SELECT n.nspname AS schema_name,c.relname AS table_name FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind IN ('r','p') AND n.nspname='public'
          AND c.relname NOT IN ('schema_migration','environment_marker') ORDER BY c.relname`.execute(trx);
      for (const required of ['retention_policy', 'blacklist_catalog']) {
        if (!tables.rows.some(table => table.table_name === required)) {
          throw new Error('UAT_BUSINESS_NOT_EMPTY: 默认配置表缺失，不会重建或覆盖');
        }
      }
      for (const table of tables.rows) {
        await sql`LOCK TABLE ${sql.id(table.schema_name, table.table_name)} IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
      }
      for (const table of tables.rows) {
        if (table.table_name === 'team_category') {
          const defaults = await trx.selectFrom('team_category').selectAll().orderBy('id').execute();
          const names = ['平台课程', '基金会', 'VIP 团队', '定制团队', '非定制团队'];
          if (defaults.length !== names.length || defaults.some((row, index) => row.id !== `70000000-0000-4000-8000-00000000000${index + 1}` || row.name !== names[index] || row.version !== 1 || row.archived_at !== null)) {
            throw new Error('UAT_BUSINESS_NOT_EMPTY: 团队类别已被修改，不会覆盖');
          }
          continue;
        }
        if (table.table_name === 'blacklist_catalog') {
          const defaults = await trx.selectFrom('blacklist_catalog').selectAll().execute();
          const row = defaults[0];
          if (defaults.length !== 1 || row?.singleton !== true || row.version !== 1) {
            throw new Error('UAT_BUSINESS_NOT_EMPTY: 黑名单目录已被修改，不会覆盖');
          }
          continue;
        }
        if (table.table_name === 'retention_policy') {
          const defaults = await trx.selectFrom('retention_policy').selectAll().execute();
          const row = defaults[0];
          if (defaults.length !== 1 || row?.singleton !== true || row.version !== 1 ||
            row.identity_retention_days !== null || row.phone_retention_days !== null ||
            row.export_retention_hours !== 24 || row.auto_delete_enabled !== false) {
            throw new Error('UAT_BUSINESS_NOT_EMPTY: 资料保留策略已被修改，不会覆盖');
          }
          continue;
        }
        if (table.table_name === 'stay_settings') {
          // Migration seeds one baseline configuration; edited settings are business data.
          const defaults = await trx.selectFrom('stay_settings').selectAll().execute();
          const row = defaults[0];
          if (defaults.length !== 1 || !row?.singleton || row.version !== 1 || !row.no_show_enabled || row.no_show_local_time !== '22:00:00' || row.overdue_auto_checkout_enabled || row.card_expiry_local_time !== null || row.updated_by !== null) {
            throw new Error('UAT_BUSINESS_NOT_EMPTY: 住宿规则已被修改，不会覆盖');
          }
          continue;
        }
        const rows = await sql<{ present: number }>`SELECT 1 AS present FROM ${sql.id(table.schema_name, table.table_name)} LIMIT 1`.execute(trx);
        if (rows.rows.length !== 0) throw new Error('UAT_BUSINESS_NOT_EMPTY: 业务数据不为空，不会清空或覆盖');
      }
      const pendingJobs = await sql<{ present: number }>`SELECT 1 AS present FROM m0_jobs.job LIMIT 1`.execute(trx);
      if (pendingJobs.rows.length !== 0) throw new Error('UAT_BUSINESS_NOT_EMPTY: 后台任务不为空');
      const staffCount = await writeStaff(trx, options.mode);
      if (options.mode !== 'empty') await writeSyntheticInventory(trx);
      await trx.insertInto('audit_event').values({ actor_id: null, action: 'SYNTHETIC_UAT_IMPORT', entity_type: 'environment',
        entity_id: 'UAT', before_after: { mode: options.mode, staffCount, guestRooms: options.mode === 'empty' ? 0 : 48, beds: options.mode === 'empty' ? 0 : 108, utilityRooms: options.mode === 'empty' ? 0 : 3 }, request_id: randomUUID() }).execute();
      return { label: '合成数据', mode: options.mode, staffCount, guestRooms: options.mode === 'empty' ? 0 : 48, beds: options.mode === 'empty' ? 0 : 108, utilityRooms: options.mode === 'empty' ? 0 : 3, deferredMilestones: ['M2', 'M3', 'M4'] };
    });
  } finally { await handle.destroy(); }
}

export async function bootstrapDevelopment(options: { connectionString: string; markerToken: string }): Promise<{ created: boolean }> {
  const expected = inspectDatabaseUrl(options.connectionString, 'uat');
  const digest = markerDigest(options.markerToken);
  const handle = createDatabase(options.connectionString);
  const client = await handle.pool.connect().catch(async (error: unknown) => {
    await handle.destroy();
    throw error;
  });
  let locked = false;
  try {
    await assertActualDatabase(client, expected.database, 'uat');
    const acquired = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS locked', ['734918238412973']);
    locked = acquired.rows[0]?.locked === true;
    if (!locked) throw new Error('BOOTSTRAP_ALREADY_RUNNING: 此环境已在初始化');
    const relation = await client.query<{ relkind: string }>(`SELECT c.relkind FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='environment_marker'`);
    if (relation.rows.length === 0) {
      await assertEmptyDatabase(client);
      await migrate(handle.pool);
      await initializeEnvironment(handle.pool, options.connectionString, 'UAT', options.markerToken);
      await importSyntheticData({ ...options, mode: 'scenario' });
      return { created: true };
    }
    if (relation.rows[0]?.relkind !== 'r') throw new Error('UAT_MARKER_REQUIRED: 环境标记结构不可信');
    const marker = await handle.db.selectFrom('environment_marker').selectAll().where('singleton', '=', true).executeTakeFirst();
    if (!marker || marker.purpose !== 'UAT' || marker.token_hash.length !== digest.length ||
      !timingSafeEqual(Buffer.from(marker.token_hash), Buffer.from(digest))) {
      throw new Error('UAT_MARKER_REQUIRED: 不接受已有库中缺失或不匹配的 UAT 标记');
    }
    const origin = await client.query<{ id: string }>(`SELECT id FROM audit_event
      WHERE action='SYNTHETIC_UAT_IMPORT' AND entity_type='environment' AND entity_id='UAT'
        AND before_after->>'mode'='scenario' AND before_after->>'staffCount'='4' LIMIT 1`);
    if (origin.rows.length !== 1) throw new Error('BOOTSTRAP_PROVENANCE_REQUIRED: 已有库缺少完整合成初始化审计，拒绝重置');
    await migrate(handle.pool);
    return { created: false };
  } finally {
    try { if (locked) await client.query('SELECT pg_advisory_unlock($1::bigint)', ['734918238412973']); }
    finally { client.release(); await handle.destroy(); }
  }
}

/** Explicit CLI initialization of a genuinely empty UAT database, without importing a mode. */
export async function initializeUatEnvironment(options: { connectionString: string; markerToken: string }): Promise<void> {
  const expected = inspectDatabaseUrl(options.connectionString, 'uat');
  markerDigest(options.markerToken);
  const handle = createDatabase(options.connectionString);
  const client = await handle.pool.connect().catch(async (error: unknown) => {
    await handle.destroy();
    throw error;
  });
  let locked = false;
  try {
    await assertActualDatabase(client, expected.database, 'uat');
    const acquired = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS locked', ['734918238412973']);
    locked = acquired.rows[0]?.locked === true;
    if (!locked) throw new Error('BOOTSTRAP_ALREADY_RUNNING: 此环境已在初始化');
    await assertEmptyDatabase(client);
    await migrate(handle.pool);
    await initializeEnvironment(handle.pool, options.connectionString, 'UAT', options.markerToken);
  } finally {
    try { if (locked) await client.query('SELECT pg_advisory_unlock($1::bigint)', ['734918238412973']); }
    finally { client.release(); await handle.destroy(); }
  }
}
