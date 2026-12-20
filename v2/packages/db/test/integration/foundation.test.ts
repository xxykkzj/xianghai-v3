import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDatabase, migrate, migrationsDirectory } from '../../src/index.js';
import { prepareTestDatabase } from '../../src/testing.js';
import { assertEmptyDatabase, acquireTestLock } from '../../src/safety.js';

const handle = createDatabase(inject('databaseUrl'));
const migrationFiles = (await readdir(migrationsDirectory)).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/u.test(name)).sort();
beforeAll(async () => { await handle.pool.query('SELECT 1'); });
afterAll(async () => { await handle.destroy(); });

describe('OPS-02 PostgreSQL migrations and test isolation', () => {
  it('contains checked SQL migrations, pg-boss schema, and core tables', async () => {
    const result = await handle.pool.query<{ version: string }>('SELECT version FROM schema_migration ORDER BY version');
    expect(result.rows.map((row) => row.version)).toEqual(migrationFiles.map((name) => name.slice(0, 4)));
    for (const name of ['staff', 'staff_role', 'session', 'idempotency', 'audit_event', 'outbox', 'environment_marker']) {
      expect((await handle.pool.query<{ relation: string }>('SELECT to_regclass($1)::text AS relation', [name])).rows[0]?.relation).toBe(name);
    }
    expect((await handle.pool.query<{ relation: string }>("SELECT to_regclass('m0_jobs.job')::text AS relation")).rows[0]?.relation).toBe('m0_jobs.job');
    await expect(migrate(handle.pool)).resolves.toEqual([]);
  });
  it('rejects checksum drift without editing applied database state', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hms-v2-migration-test-'));
    for (const filename of migrationFiles) {
      const content = await readFile(join(migrationsDirectory, filename), 'utf8');
      await writeFile(join(dir, filename), content + (filename === migrationFiles[0] ? '\n-- drift\n' : ''));
    }
    await expect(migrate(handle.pool, dir)).rejects.toThrow('MIGRATION_DRIFT');
    expect((await handle.pool.query('SELECT * FROM schema_migration')).rowCount).toBe(migrationFiles.length);
  });
  it('refuses a nonempty database without removing any data', async () => {
    const client = await handle.pool.connect();
    try { await expect(assertEmptyDatabase(client)).rejects.toThrow('DATABASE_NOT_EMPTY'); }
    finally { client.release(); }
    expect((await handle.pool.query('SELECT * FROM schema_migration')).rowCount).toBe(migrationFiles.length);
  });
  it('rejects a second runner while global setup owns the lock', async () => {
    const client = await handle.pool.connect();
    try { await expect(acquireTestLock(client)).rejects.toThrow('DATABASE_TEST_RUN_ACTIVE'); }
    finally { client.release(); }
  });
  it('OPS-01 audit rows are append-only, including no truncate', async () => {
    const id = randomUUID();
    await handle.pool.query('INSERT INTO audit_event(id,action,entity_type,entity_id,before_after,request_id) VALUES($1,$2,$3,$4,$5,$6)', [id, 'TEST', 'test', id, {}, id]);
    await expect(handle.pool.query('DELETE FROM audit_event WHERE id=$1', [id])).rejects.toThrow('AUDIT_APPEND_ONLY');
    await expect(handle.pool.query('UPDATE audit_event SET action=$1 WHERE id=$2', ['CHANGED', id])).rejects.toThrow('AUDIT_APPEND_ONLY');
    // A plain TRUNCATE now reaches the device-move reason FK before the audit trigger.
    const client = await handle.pool.connect();
    try {
      await client.query('BEGIN');
      try {
        await expect(client.query('TRUNCATE audit_event')).rejects.toMatchObject({
          code: '0A000', message: expect.stringContaining('foreign key constraint'),
        });
      } finally { await client.query('ROLLBACK'); }
      await client.query('BEGIN');
      try {
        await expect(client.query('TRUNCATE audit_event CASCADE')).rejects.toThrow('AUDIT_APPEND_ONLY');
      } finally { await client.query('ROLLBACK'); }
    } finally { client.release(); }
    expect((await handle.pool.query<{ action: string }>('SELECT action FROM audit_event WHERE id=$1', [id])).rows)
      .toEqual([{ action: 'TEST' }]);
  });
});

it('OPS-02 a failed SQL migration rolls back both DDL and version ledger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hms-v2-failed-migration-'));
  for (const filename of migrationFiles) {
    await writeFile(join(dir, filename), await readFile(join(migrationsDirectory, filename), 'utf8'));
  }
  const nextVersion = String(Number(migrationFiles.at(-1)?.slice(0, 4)) + 1).padStart(4, '0');
  await writeFile(join(dir, `${nextVersion}_intentional_failure.sql`), 'CREATE TABLE migration_rollback_probe(id uuid); SELECT nonexistent_migration_function();');
  await expect(migrate(handle.pool, dir)).rejects.toThrow('nonexistent_migration_function');
  expect((await handle.pool.query<{ relation: string | null }>("SELECT to_regclass('migration_rollback_probe')::text AS relation")).rows[0]?.relation).toBeNull();
  expect((await handle.pool.query('SELECT * FROM schema_migration')).rowCount).toBe(migrationFiles.length);
});


it('OPS-02 V2_TEST_DATABASE_URL selects the existing database and never starts a second container', async () => {
  const before = process.env['V2_TEST_DATABASE_URL'];
  process.env['V2_TEST_DATABASE_URL'] = inject('databaseUrl');
  try {
    await expect(prepareTestDatabase()).rejects.toThrow('DATABASE_TEST_RUN_ACTIVE');
  } finally {
    if (before === undefined) delete process.env['V2_TEST_DATABASE_URL'];
    else process.env['V2_TEST_DATABASE_URL'] = before;
  }
});
