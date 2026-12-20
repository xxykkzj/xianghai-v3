import { expect, it } from 'vitest';
import { deploymentDatabaseConfiguration, formalAccountsEnabled } from './deployment-config.js';
const marker = 'synthetic-trusted-marker-at-least-24';
it('OPS-02 M0-N3 compiled services require explicit purpose and a separate trusted marker', () => {
 for (const purpose of ['test','uat','production'] as const) expect(deploymentDatabaseConfiguration({ V2_DATABASE_PURPOSE: purpose, V2_ENVIRONMENT_MARKER: marker })).toEqual({ databasePurpose: purpose, markerToken: marker });
 for (const environment of [{}, { V2_DATABASE_PURPOSE: 'production' }, { V2_DATABASE_PURPOSE: 'prod', V2_ENVIRONMENT_MARKER: marker }, { V2_DATABASE_PURPOSE: 'production', V2_UAT_MARKER: marker }, { V2_DATABASE_PURPOSE: 'uat', V2_ENVIRONMENT_MARKER: marker, V2_UAT_MARKER: marker + 'x' }]) expect(() => deploymentDatabaseConfiguration(environment)).toThrow();
 expect(deploymentDatabaseConfiguration({ V2_DATABASE_PURPOSE: 'uat', V2_UAT_MARKER: marker })).toEqual({ databasePurpose: 'uat', markerToken: marker });
});

it('formal accounts default off and reject ambiguous modes',()=>{
 expect(formalAccountsEnabled({})).toBe(false);expect(formalAccountsEnabled({V2_ACCOUNTS_ENABLED:'false'})).toBe(false);expect(formalAccountsEnabled({V2_ACCOUNTS_ENABLED:'true'})).toBe(true);expect(()=>formalAccountsEnabled({V2_ACCOUNTS_ENABLED:'TRUE'})).toThrow('ACCOUNT_MODE_INVALID');
});
