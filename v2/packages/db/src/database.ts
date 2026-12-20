import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './types.js';

export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({ connectionString, max: 12, connectionTimeoutMillis: 5_000,
    application_name: 'hms-v2', options: '-c timezone=UTC',
    // A PostgreSQL business date is a date string, never a host-local midnight.
    types: { getTypeParser: (oid, format) => oid === 1082 && format !== 'binary' ? (value: string) => value : pg.types.getTypeParser(oid, format) } });
  pool.on('error', () => {
    process.stderr.write(`${JSON.stringify({ level: 'error', code: 'DATABASE_POOL_ERROR', message: '数据库后台连接中断，请检查服务状态' })}\n`);
  });
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  let destroyed = false;
  return { db, pool, destroy: async () => {
    if (destroyed) return;
    destroyed = true;
    await db.destroy();
    // Kysely initializes lazily; callers may have used only the exposed pg pool.
    if (!pool.ended && !pool.ending) await pool.end();
  } };
}
