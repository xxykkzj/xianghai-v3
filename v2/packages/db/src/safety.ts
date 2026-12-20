import type { PoolClient } from 'pg';

export type DatabasePurpose = 'test' | 'uat' | 'production';
const TEST_LOCK = '734918238412971';

export function assertDatabaseName(name: string, purpose: DatabasePurpose): void {
  const valid = purpose === 'test'
    ? /^[a-z][a-z0-9_]*_test[a-z0-9_]*$/u.test(name) && !name.includes('_uat_')
    : purpose === 'uat'
      ? /^[a-z][a-z0-9_]*_uat_[a-z0-9_]+$/u.test(name) && !name.includes('_test')
      : purpose === 'production' && /^[a-z][a-z0-9_]*_prod_[a-z0-9_]+$/u.test(name) && !name.includes('_test') && !name.includes('_uat_');
  if (!valid) throw new Error('DATABASE_TARGET_REJECTED: 数据库名称不符合隔离环境规则');
}

export function inspectDatabaseUrl(connectionString: string, purpose: DatabasePurpose): { database: string } {
  try {
    const url = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('protocol');
    // Connection-string query parameters can override the apparent database or host.
    for (const key of url.searchParams.keys()) {
      if (!['sslmode', 'ssl', 'application_name', 'connect_timeout'].includes(key)) throw new Error('parameter');
    }
    const database = decodeURIComponent(url.pathname.slice(1));
    assertDatabaseName(database, purpose);
    return { database };
  } catch {
    // Never echo the URL: it may contain credentials.
    throw new Error('DATABASE_TARGET_REJECTED: 请提供明确命名的专用隔离数据库');
  }
}

export async function assertActualDatabase(client: PoolClient, expected: string, purpose: DatabasePurpose): Promise<void> {
  const result = await client.query<{ name: string }>('SELECT current_database() AS name');
  const actual = result.rows[0]?.name;
  if (actual !== expected) throw new Error('DATABASE_TARGET_REJECTED: 实际数据库与连接配置不一致');
  assertDatabaseName(actual, purpose);
}

export async function acquireTestLock(client: PoolClient): Promise<void> {
  const result = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS locked', [TEST_LOCK]);
  if (result.rows[0]?.locked !== true) throw new Error('DATABASE_TEST_RUN_ACTIVE: 已有测试正在使用此库');
}
export async function releaseTestLock(client: PoolClient): Promise<void> {
  await client.query('SELECT pg_advisory_unlock($1::bigint)', [TEST_LOCK]);
}

export async function assertEmptyDatabase(client: PoolClient): Promise<void> {
  // pg_catalog is intentional: information_schema hides objects the caller cannot access.
  // Unknown schemas, zero-row tables, user routines/types and large objects all mean nonempty.
  const result = await client.query<{ object_count: number }>(`
    WITH user_namespaces AS (
      SELECT oid, nspname FROM pg_catalog.pg_namespace
      WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'
    ), objects AS (
      SELECT oid FROM user_namespaces WHERE nspname <> 'public'
      UNION ALL SELECT c.oid FROM pg_catalog.pg_class c JOIN user_namespaces n ON c.relnamespace=n.oid
      UNION ALL SELECT p.oid FROM pg_catalog.pg_proc p JOIN user_namespaces n ON p.pronamespace=n.oid
      UNION ALL SELECT t.oid FROM pg_catalog.pg_type t JOIN user_namespaces n ON t.typnamespace=n.oid
      UNION ALL SELECT c.oid FROM pg_catalog.pg_collation c JOIN user_namespaces n ON c.collnamespace=n.oid
      UNION ALL SELECT o.oid FROM pg_catalog.pg_operator o JOIN user_namespaces n ON o.oprnamespace=n.oid
      UNION ALL SELECT o.oid FROM pg_catalog.pg_opclass o JOIN user_namespaces n ON o.opcnamespace=n.oid
      UNION ALL SELECT o.oid FROM pg_catalog.pg_opfamily o JOIN user_namespaces n ON o.opfnamespace=n.oid
      UNION ALL SELECT c.oid FROM pg_catalog.pg_conversion c JOIN user_namespaces n ON c.connamespace=n.oid
      UNION ALL SELECT t.oid FROM pg_catalog.pg_ts_config t JOIN user_namespaces n ON t.cfgnamespace=n.oid
      UNION ALL SELECT t.oid FROM pg_catalog.pg_ts_dict t JOIN user_namespaces n ON t.dictnamespace=n.oid
      UNION ALL SELECT t.oid FROM pg_catalog.pg_ts_parser t JOIN user_namespaces n ON t.prsnamespace=n.oid
      UNION ALL SELECT t.oid FROM pg_catalog.pg_ts_template t JOIN user_namespaces n ON t.tmplnamespace=n.oid
      UNION ALL SELECT e.oid FROM pg_catalog.pg_extension e WHERE e.extname <> 'plpgsql'
      UNION ALL SELECT oid FROM pg_catalog.pg_largeobject_metadata
      UNION ALL SELECT oid FROM pg_catalog.pg_event_trigger
      UNION ALL SELECT oid FROM pg_catalog.pg_foreign_server
      UNION ALL SELECT oid FROM pg_catalog.pg_foreign_data_wrapper
      UNION ALL SELECT oid FROM pg_catalog.pg_transform
      UNION ALL SELECT oid FROM pg_catalog.pg_language WHERE lanname NOT IN ('internal','c','sql','plpgsql')
      UNION ALL SELECT oid FROM pg_catalog.pg_publication
      UNION ALL SELECT oid FROM pg_catalog.pg_subscription
    ) SELECT count(*)::int AS object_count FROM objects`);
  if (result.rows[0]?.object_count !== 0) throw new Error('DATABASE_NOT_EMPTY: 数据库必须为空，不会自动清除已有对象');
}
