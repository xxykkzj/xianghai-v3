import { timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { markerDigest } from './environment.js';
import { migrate } from './migrate.js';
import { assertActualDatabase, inspectDatabaseUrl } from './safety.js';

/** Existing UAT environments only. First-time initialization uses the guarded bootstrap. */
export async function migrateUatDatabase(pool: Pool, connectionString: string, markerToken: string, migrationsDir?: string): Promise<string[]> {
  const expected = inspectDatabaseUrl(connectionString, 'uat');
  const digest = markerDigest(markerToken);
  const client = await pool.connect();
  try {
    await assertActualDatabase(client, expected.database, 'uat');
    const relation = await client.query<{ relkind: string }>(`SELECT c.relkind FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname='environment_marker'`);
    if (relation.rows[0]?.relkind !== 'r') throw new Error('UAT_MARKER_REQUIRED: 新环境请使用受保护的初始化流程');
    const result = await client.query<{ purpose: string; token_hash: string }>('SELECT purpose,token_hash FROM environment_marker WHERE singleton=true');
    const marker = result.rows[0];
    if (!marker || marker.purpose !== 'UAT' || marker.token_hash.length !== digest.length ||
      !timingSafeEqual(Buffer.from(marker.token_hash), Buffer.from(digest))) {
      throw new Error('UAT_MARKER_REQUIRED: 不匹配的 UAT 环境标记');
    }
    return await migrate(pool, migrationsDir);
  } finally { client.release(); }
}
