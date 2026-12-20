import { fileURLToPath } from 'node:url';
import { deploymentDatabaseConfiguration } from './deployment-config.js';
import { createDatabase, migrateEnvironmentDatabase } from '@hms/db';
import { requiredEnvironment, reportStartupFailure } from './configuration.js';
try {
  const connectionString = requiredEnvironment('DATABASE_URL');
  const { databasePurpose, markerToken } = deploymentDatabaseConfiguration();
  if (databasePurpose === 'test') throw new Error('MIGRATION_PURPOSE_REJECTED');
  const handle = createDatabase(connectionString);
  try {
    const applied = await migrateEnvironmentDatabase(handle.pool, connectionString, databasePurpose, markerToken, fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../../packages/db/migrations/' : './migrations/', import.meta.url)));
    process.stdout.write(`${JSON.stringify({ applied })}\n`);
  } finally { await handle.destroy(); }
} catch { reportStartupFailure(); }
