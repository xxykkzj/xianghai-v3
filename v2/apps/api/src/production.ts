import { readUatPasswords, validateUatPasswords } from './uat-password-config.js';
import { deploymentDatabaseConfiguration, deploymentListenHost, formalAccountsEnabled } from './deployment-config.js';
import { configuredServices } from './configured-services.js';
import { fileURLToPath } from 'node:url';
import { createApplication } from './application.js';
import { requiredEnvironment, safeLog, reportStartupFailure } from './configuration.js';
try {
  const database = deploymentDatabaseConfiguration();
  const uatPasswords = validateUatPasswords(await readUatPasswords(process.env['V2_UAT_PASSWORD_FILE']), database.databasePurpose);
  const handle = await createApplication({ connectionString: requiredEnvironment('DATABASE_URL'), ...configuredServices(), origin: requiredEnvironment('V2_ORIGIN'),
    secureCookies: true, accountsEnabled: formalAccountsEnabled(), migrationsDir: fileURLToPath(new URL('./migrations/', import.meta.url)), ...database, uatPasswords, logSink: safeLog });
  await handle.app.listen({ port: Number(process.env['PORT'] ?? 4300), host: deploymentListenHost() });
  safeLog({ code: 'API_READY', port: Number(new URL(await handle.app.getUrl()).port) });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void handle.close(); });
} catch { reportStartupFailure(); }
