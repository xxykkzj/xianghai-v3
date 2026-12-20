import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Pool } from 'pg';

export const migrationsDirectory = fileURLToPath(new URL('../migrations/', import.meta.url));
const MIGRATION_LOCK = '734918238412972';
interface Migration { version: string; filename: string; sql: string; checksum: string }

async function readMigrations(directory: string): Promise<Migration[]> {
  const filenames = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  if (filenames.length === 0) throw new Error('MIGRATION_MISSING: 没有可执行的 SQL 迁移');
  const versions = new Set<string>();
  const result: Migration[] = [];
  for (const filename of filenames) {
    const match = /^(\d{4})_[a-z0-9_]+\.sql$/u.exec(filename);
    const version = match?.[1];
    if (!version || versions.has(version)) throw new Error('MIGRATION_INVALID: 迁移名称或版本重复');
    versions.add(version);
    const sql = await readFile(join(directory, filename), 'utf8');
    result.push({ version, filename, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  return result;
}

export async function migrate(pool: Pool, directory = migrationsDirectory): Promise<string[]> {
  const migrations = await readMigrations(directory);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [MIGRATION_LOCK]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      version text PRIMARY KEY, filename text NOT NULL, checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = await client.query<{ version: string; filename: string; checksum: string }>(
      'SELECT version, filename, checksum FROM schema_migration ORDER BY version');
    for (const [index, record] of applied.rows.entries()) {
      const migration = migrations[index];
      if (!migration || migration.version !== record.version || migration.filename !== record.filename || migration.checksum !== record.checksum) {
        throw new Error('MIGRATION_DRIFT: 已应用迁移与版本化 SQL 不一致');
      }
    }
    const pending = migrations.slice(applied.rows.length);
    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migration(version,filename,checksum) VALUES($1,$2,$3)',
        [migration.version, migration.filename, migration.checksum]);
    }
    await client.query('COMMIT');
    return pending.map((migration) => migration.version);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

/** Runtime readiness: validate the complete ledger without applying SQL or creating any objects. */
export async function verifyMigrations(pool: Pool, directory = migrationsDirectory): Promise<void> {
  const migrations = await readMigrations(directory);
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const applied = await client.query<{ version: string; filename: string; checksum: string }>(
      'SELECT version, filename, checksum FROM schema_migration ORDER BY version');
    for (const [index, record] of applied.rows.entries()) {
      const migration = migrations[index];
      if (!migration || migration.version !== record.version || migration.filename !== record.filename || migration.checksum !== record.checksum) {
        throw new Error('MIGRATION_DRIFT: 已应用迁移与运行版本不一致');
      }
    }
    if (applied.rows.length !== migrations.length) throw new Error('MIGRATION_REQUIRED: 请先执行已审核的数据库迁移');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
