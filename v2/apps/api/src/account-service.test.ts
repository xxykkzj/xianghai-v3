import type { Database } from '@hms/db';
import type { FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { beforeEach, expect, it, vi } from 'vitest';
import { accountMutation, verifyAccountPassword } from './account-security.js';
import { changeAccountPassword } from './account-service.js';
import type { Runtime } from './runtime.js';

vi.mock('./account-security.js', () => ({
  accountBudget: vi.fn(),
  accountMutation: vi.fn(),
  verifyAccountPassword: vi.fn(),
}));
vi.mock('./uat-password-config.js', () => ({
  hashUatPassword: vi.fn().mockResolvedValue({ salt: 'synthetic-salt', hash: 'synthetic-hash' }),
}));

const staffId = '00000000-0000-4000-8000-000000000001';
const password = 'Synthetic-initial-password';
const account = { must_change_password: true };
const updateTable = vi.fn();
const insertInto = vi.fn();
const db = {
  selectFrom: () => ({ selectAll: () => ({ where: () => ({ executeTakeFirst: async () => account }) }) }),
  updateTable,
  insertInto,
} as unknown as Kysely<Database>;
const runtime = { db } as Runtime;
const request = { actor: { id: staffId } } as FastifyRequest;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(accountMutation).mockImplementation(async (_runtime, _request, _target, _operation, _input, _admin, perform) => perform(db, staffId));
});

it('R06 rejects the verified current password without updating the account or its audit', async () => {
  vi.mocked(verifyAccountPassword).mockResolvedValue(true);
  await expect(changeAccountPassword(runtime, request, staffId, password, password))
    .rejects.toMatchObject({ code: 'ACCOUNT_PASSWORD_UNCHANGED' });
  expect(updateTable).not.toHaveBeenCalled();
  expect(insertInto).not.toHaveBeenCalled();
});

it('R06 returns the wrong-current-password error when both fields contain the same wrong password', async () => {
  vi.mocked(verifyAccountPassword).mockResolvedValue(false);
  await expect(changeAccountPassword(runtime, request, staffId, password, password))
    .rejects.toMatchObject({ code: 'ACCOUNT_PASSWORD_INVALID' });
  expect(updateTable).not.toHaveBeenCalled();
});
