import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { createDatabase } from './database.js';
import { initializeEnvironment } from './environment.js';
import { migrate } from './migrate.js';
import { acquireTestLock, assertActualDatabase, assertEmptyDatabase, inspectDatabaseUrl, releaseTestLock } from './safety.js';

export interface TestDatabaseOptions { connectionString?: string; migrationsDir?: string }
export async function prepareTestDatabase(options: TestDatabaseOptions = {}) {
  const external = options.connectionString ?? process.env['V2_TEST_DATABASE_URL'];
  let stopContainer: (() => Promise<void>) | undefined;
  let connectionString: string;
  if (external !== undefined) {
    inspectDatabaseUrl(external, 'test');
    connectionString = external;
  } else {
    const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
    const container = await new PostgreSqlContainer('postgres:16.13-alpine')
      .withDatabase(`hms_test_${randomUUID().replaceAll('-', '')}`).start();
    stopContainer = async () => { await container.stop(); };
    connectionString = container.getConnectionUri();
  }
  const expected = inspectDatabaseUrl(connectionString, 'test');
  const handle = createDatabase(connectionString);
  let client: PoolClient | undefined;
  let locked = false;
  try {
    client = await handle.pool.connect();
    await assertActualDatabase(client, expected.database, 'test');
    await acquireTestLock(client);
    locked = true;
    await assertEmptyDatabase(client);
    await migrate(handle.pool, options.migrationsDir);
    await initializeEnvironment(handle.pool, connectionString, 'TEST', randomUUID());
    let closed = false;
    const lockClient = client;
    return { db: handle.db, pool: handle.pool, connectionString, close: async () => {
      if (closed) return;
      closed = true;
      try { await releaseTestLock(lockClient); }
      finally {
        lockClient.release();
        try { await handle.destroy(); } finally { await stopContainer?.(); }
      }
    } };
  } catch (error) {
    try { if (client && locked) await releaseTestLock(client); }
    finally {
      client?.release();
      try { await handle.destroy(); } finally { await stopContainer?.(); }
    }
    throw error;
  }
}
