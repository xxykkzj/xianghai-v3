import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { seedSyntheticStaff } from '@hms/uat-data';
import { parseInventoryWorkbook } from '@hms/domain/server';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { prepareTestDatabase } from '@hms/db/testing';
const database = await prepareTestDatabase();
await seedSyntheticStaff(database.db);
const token = randomBytes(32).toString('hex'); const csrf = randomBytes(32).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
await database.db.insertInto('session').values({ id: randomUUID(), staff_id: '00000000-0000-4000-8000-000000000001', token_hash: hash(token), csrf_hash: hash(csrf), expires_at: new Date(Date.now() + 60_000) }).execute();
const child = spawn(process.execPath, ['apps/api/dist/production.js'], { env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: database.connectionString,
  V2_ORIGIN: 'https://synthetic.example.invalid', V2_DATABASE_PURPOSE: 'test', V2_ENVIRONMENT_MARKER: 'synthetic-only-isolated-test-marker', V2_UAT_MARKER: undefined, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
const closed = once(child, 'exit');
let output = '';
child.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
try {
  if (!child.stdout) throw new Error('PRODUCTION_STDOUT_MISSING');
  const lines = createInterface({ input: child.stdout });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('PRODUCTION_STARTUP_TIMEOUT')), 30_000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error('PRODUCTION_EXITED_BEFORE_READY')); });
    lines.on('line', (line: string) => {
      try {
        const value: unknown = JSON.parse(line);
        if (typeof value === 'object' && value !== null && 'code' in value && value.code === 'API_READY' && 'port' in value && typeof value.port === 'number') {
          clearTimeout(timer); resolve(value.port);
        }
      } catch { /* Do not echo uncontrolled output. */ }
    });
  });
  const base = `http://127.0.0.1:${port}`;
  for (const path of ['health/live', 'health/ready']) assert.equal((await fetch(`${base}/api/${path}`)).status, 200);
  for (const path of ['dev/identities', 'dev/login', 'dev/dingtalk/code']) assert.equal((await fetch(`${base}/api/${path}`, (path.endsWith('login') || path.endsWith('code')) ? { method: 'POST' } : {})).status, 404);
  assert.equal((await fetch(`${base}/api/mini-uat/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ installationId: randomUUID() }) })).status, 404);
  assert.equal((await fetch(`${base}/api/session`)).status, 401);
  const headers = { cookie: `hms_session=${token}; hms_csrf=${csrf}` };
  assert.equal((await fetch(`${base}/api/buildings`, { headers })).status, 200);
  const template = await fetch(`${base}/api/inventory/imports/template`, { headers });
  assert.equal(template.status, 200);
  const workbook = await parseInventoryWorkbook(new Uint8Array(await template.arrayBuffer()));
  assert.deepEqual(workbook.errors.map((error) => error.code), ['EMPTY_WORKBOOK']);
  assert.equal(output, '');
  process.stdout.write('IAM-05 OPS-02 PRODUCTION_SMOKE_OK: built API starts; migrations verified; development endpoints absent; authenticated inventory and actual XLSX template work\n');
} finally {
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
  try { await closed; } finally { clearTimeout(timer); await database.close(); }
}
