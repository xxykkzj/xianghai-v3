import type { DatabasePurpose } from '@hms/db/safety';
export function deploymentDatabaseConfiguration(environment: Record<string, string | undefined> = process.env): { databasePurpose: DatabasePurpose; markerToken: string } {
 const purpose = environment['V2_DATABASE_PURPOSE'];
 if (purpose !== 'test' && purpose !== 'uat' && purpose !== 'production') throw new Error('DATABASE_PURPOSE_REQUIRED');
 const marker = environment['V2_ENVIRONMENT_MARKER'];
 const legacy = environment['V2_UAT_MARKER'];
 if (legacy && (purpose !== 'uat' || marker && marker !== legacy)) throw new Error('ENVIRONMENT_MARKER_AMBIGUOUS');
 const selected = marker ?? (purpose === 'uat' ? legacy : undefined);
 if (!selected || selected.length < 24) throw new Error('ENVIRONMENT_MARKER_REQUIRED');
 return { databasePurpose: purpose, markerToken: selected };
}
export function deploymentListenHost(environment: NodeJS.ProcessEnv = process.env): '127.0.0.1' | '0.0.0.0' {
 const host = environment['V2_LISTEN_HOST'] ?? '127.0.0.1';
 if (host !== '127.0.0.1' && host !== '0.0.0.0') throw new Error('LISTEN_HOST_INVALID');
 return host;
}

export function formalAccountsEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
 const value = environment['V2_ACCOUNTS_ENABLED'];
 if (value !== undefined && value !== 'true' && value !== 'false') throw new Error('ACCOUNT_MODE_INVALID');
 return value === 'true';
}
