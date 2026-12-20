import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import { createDatabase, validateEnvironment } from '@hms/db';
import { prepareTestDatabase } from '@hms/db/testing';

export async function ownedTestDatabase(prefix: 'accounts' | 'account_cli') {
  const parentUrl = inject('databaseUrl'), admin = createDatabase(parentUrl);
  const name = `hms_test_${prefix}_${randomUUID().replaceAll('-', '')}`;
  let created = false, closed = false;
  let database: Awaited<ReturnType<typeof prepareTestDatabase>> | undefined;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await database?.close(); }
    finally {
      try { if (created) await admin.pool.query(`DROP DATABASE "${name}"`); }
      finally { await admin.destroy(); }
    }
  };
  try {
    await validateEnvironment(admin.pool, parentUrl, 'test');
    const url = new URL(parentUrl); url.pathname = `/${name}`;
    await admin.pool.query(`CREATE DATABASE "${name}"`);
    created = true;
    database = await prepareTestDatabase({ connectionString: url.href });
    return { ...database, close };
  } catch (error) { await close(); throw error; }
}
