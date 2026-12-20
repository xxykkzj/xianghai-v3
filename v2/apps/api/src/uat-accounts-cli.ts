import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { createDatabase, validateEnvironment, verifyMigrations } from '@hms/db';
import { deploymentDatabaseConfiguration } from './deployment-config.js';
import { hashUatPassword, readUatPasswords, validateUatPasswords } from './uat-password-config.js';
const rosterSchema = z.array(z.strictObject({ username: z.string().min(3).max(40).regex(/^[a-z0-9][a-z0-9._-]*$/u), name: z.string().min(1).max(60) })).min(1).max(20);
const staffSchema = z.array(z.strictObject({ id: z.uuid(), name: z.string().min(1).max(60) })).min(1).max(20);
async function main() {
  const [command, directory, rosterPath, ...extra] = process.argv.slice(2);
  if (!directory || !isAbsolute(directory) || extra.length) throw new Error('ARGUMENTS_INVALID');
  if (command === 'prepare') {
    if (!rosterPath || !isAbsolute(rosterPath)) throw new Error('ROSTER_REQUIRED');
    const roster = rosterSchema.parse(JSON.parse(await readFile(rosterPath, 'utf8')) as unknown);
    if (new Set(roster.map(a => a.username)).size !== roster.length) throw new Error('DUPLICATE_USERNAME');
    const expiresAt = new Date(Date.now() + 30 * 86400_000).toISOString();
    const accounts = [], staff = [], delivery = ['客房 UAT 独立管理员账号（仅合成测试）', '账号到期：' + expiresAt, ''];
    for (const entry of roster) {
      const password = randomBytes(24).toString('base64url'), staffId = randomUUID();
      accounts.push({ username: entry.username, staffId, expiresAt, ...await hashUatPassword(password) });
      staff.push({ id: staffId, name: entry.name });
      delivery.push(entry.name, '账号：' + entry.username, '密码：' + password, '');
    }
    await mkdir(directory, { mode: 0o700 }); // Must be new: existing credentials stay untouched.
    await writeFile(join(directory, 'accounts.json'), JSON.stringify({ version: 1, accounts }), { mode: 0o600, flag: 'wx' });
    await writeFile(join(directory, 'staff.json'), JSON.stringify(staff), { mode: 0o600, flag: 'wx' });
    await writeFile(join(directory, 'delivery.txt'), delivery.join('\n'), { mode: 0o600, flag: 'wx' });
    console.log('UAT_ACCOUNTS_PREPARED'); return;
  }
  if (command !== 'provision' || rosterPath) throw new Error('ARGUMENTS_INVALID');
  const config = deploymentDatabaseConfiguration();
  if (config.databasePurpose !== 'uat') throw new Error('UAT_ONLY');
  const accounts = validateUatPasswords(await readUatPasswords(join(directory, 'accounts.json')), 'uat')!;
  const staff = staffSchema.parse(JSON.parse(await readFile(join(directory, 'staff.json'), 'utf8')) as unknown);
  if (staff.length !== accounts.accounts.length || new Set(staff.map(s => s.id)).size !== staff.length || staff.some(s => !accounts.accounts.some(a => a.staffId === s.id && new Date(a.expiresAt) > new Date()))) throw new Error('ROSTER_MISMATCH');
  const connectionString = process.env['DATABASE_URL']; if (!connectionString) throw new Error('DATABASE_URL_REQUIRED');
  const database = createDatabase(connectionString);
  try {
    await validateEnvironment(database.pool, connectionString, 'uat', config.markerToken);
    await verifyMigrations(database.pool, process.env['V2_MIGRATIONS_DIR']);
    await database.db.transaction().execute(async trx => {
      for (const entry of staff) {
        await trx.insertInto('staff').values({ id: entry.id, name: entry.name, status: 'ACTIVE' }).execute();
        await trx.insertInto('staff_role').values({ staff_id: entry.id, role: 'ADMIN' }).execute();
        await trx.insertInto('audit_event').values({ actor_id: null, action: 'staff.uat-password.provisioned', entity_type: 'staff', entity_id: entry.id,
          before_after: { roles: ['ADMIN'], source: 'UAT_PASSWORD' }, request_id: randomUUID() }).execute();
      }
    });
    console.log('UAT_ACCOUNTS_PROVISIONED');
  } finally { await database.destroy(); }
}
try { await main(); } catch { console.error('UAT_ACCOUNT_OPERATION_FAILED'); process.exitCode = 1; }
