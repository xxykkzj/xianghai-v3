import { expect, it } from 'vitest';
import { accountProvisionFailure } from './account-provision-errors.js';

it('prints only allowlisted program codes, discarding all diagnostic details', () => {
  expect(accountProvisionFailure(new Error('ACCOUNT_IMPORT_CONFLICT'))).toBe('ACCOUNT_PROVISION_FAILED ACCOUNT_IMPORT_CONFLICT');
  expect(accountProvisionFailure(new Error('MIGRATION_DRIFT: synthetic-private-value'))).toBe('ACCOUNT_PROVISION_FAILED MIGRATION_DRIFT');
});

it('does not expose unknown errors, all-uppercase sensitive values or driver properties', () => {
  for (const error of [new Error('SYNTHETIC_PRIVATE_PASSWORD'), new Error('ACCOUNT_IMPORT_CONFLICT\nprivate-value'),
    Object.assign(new Error('duplicate synthetic-user synthetic-hash'), { code: '23505' }),
    { message: 'ACCOUNT_IMPORT_CONFLICT', detail: 'synthetic-private-value' }, 'synthetic-private-value', undefined]) {
    expect(accountProvisionFailure(error)).toBe('ACCOUNT_PROVISION_FAILED');
  }
});
