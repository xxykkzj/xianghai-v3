/** Separate disposable UAT database acceptance. Does not reuse V2_TEST_DATABASE_URL. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDatabase, migrateUatDatabase, verifyMigrations } from '@hms/db';
import { acquireTestLock, assertActualDatabase, assertEmptyDatabase, inspectDatabaseUrl, releaseTestLock } from '@hms/db/safety';
import { bootstrapDevelopment, initializeUatEnvironment } from '../src/index.js';

let connectionString = process.env['V2_UAT_TEST_DATABASE_URL'];
let stopContainer: (() => Promise<void>) | undefined;
if (connectionString === undefined) {
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const container = await new PostgreSqlContainer('postgres:16.13-alpine').withDatabase(`hms_uat_${randomUUID().replaceAll('-', '')}`).start();
  connectionString = container.getConnectionUri();
  stopContainer = async () => { await container.stop(); };
}
const expected = inspectDatabaseUrl(connectionString, 'uat');
const handle = createDatabase(connectionString);
const lockClient = await handle.pool.connect();
const markerToken = randomUUID();
try {
  await assertActualDatabase(lockClient, expected.database, 'uat');
  await acquireTestLock(lockClient);
  await assertEmptyDatabase(lockClient);
  const fixture = `bootstrap_probe_${randomUUID().replaceAll('-', '')}`;
  await handle.pool.query(`CREATE TABLE "${fixture}" (value text NOT NULL)`);
  await handle.pool.query(`INSERT INTO "${fixture}" VALUES ('synthetic-preserved')`);
  await assert.rejects(bootstrapDevelopment({ connectionString, markerToken }), /DATABASE_NOT_EMPTY/u);
  await assert.rejects(initializeUatEnvironment({ connectionString, markerToken }), /DATABASE_NOT_EMPTY/u);
  await assert.rejects(migrateUatDatabase(handle.pool, connectionString, markerToken), /UAT_MARKER_REQUIRED/u);
  assert.equal((await handle.pool.query<{ value: string }>(`SELECT value FROM "${fixture}"`)).rows[0]?.value, 'synthetic-preserved');
  assert.equal((await handle.pool.query<{ name: string | null }>("SELECT to_regclass('environment_marker')::text AS name")).rows[0]?.name, null);
  assert.equal((await handle.pool.query<{ name: string | null }>("SELECT to_regclass('schema_migration')::text AS name")).rows[0]?.name, null);
  // Remove this script's explicitly owned single fixture, after proving refusal preserved it.
  await handle.pool.query(`DROP TABLE "${fixture}"`);
  if (process.argv.includes('--initialize-only')) {
    const selected = process.argv.find((arg) => arg.startsWith('--mode='))?.slice(7) ?? 'scenario';
    assert.ok(['empty', 'scenario', 'team'].includes(selected));
    const invoke = (command: string) => spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/cli.ts', import.meta.url)), selected, command], {
      encoding: 'utf8', env: { ...process.env, V2_UAT_DATABASE_URL: connectionString, V2_UAT_MARKER: markerToken },
    });
    const initialized = invoke('--initialize-environment');
    assert.equal(initialized.status, 0, initialized.stderr);
    assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, 0);
    await verifyMigrations(handle.pool);
    const again = invoke('--initialize-environment');
    assert.equal(again.status, 1);
    assert.equal(again.stderr, 'SYNTHETIC_CLI_FAILED: 请核对合成模式、专用 UAT 空库、迁移和环境标记。\n');
    assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, 0);
    await handle.pool.query("UPDATE stay_settings SET version=2,card_expiry_local_time='12:00'");
    const changedSettings = invoke('--import');
    assert.equal(changedSettings.status, 1);
    assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, 0);
    assert.equal((await handle.pool.query<{ card_expiry_local_time: string }>('SELECT card_expiry_local_time::text FROM stay_settings')).rows[0]?.card_expiry_local_time, '12:00:00');
    // Undo only this isolated acceptance fixture after proving refusal preserves it.
    await handle.pool.query('UPDATE stay_settings SET version=1,card_expiry_local_time=null');
    await handle.pool.query("UPDATE team_category SET name='合成已修改类别',version=2 WHERE id='70000000-0000-4000-8000-000000000001'");
    const changedCategory = invoke('--import');
    assert.equal(changedCategory.status, 1);
    assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, 0);
    assert.equal((await handle.pool.query<{ name: string }>("SELECT name FROM team_category WHERE id='70000000-0000-4000-8000-000000000001'")).rows[0]?.name, '合成已修改类别');
    await handle.pool.query("UPDATE team_category SET name='平台课程',version=1 WHERE id='70000000-0000-4000-8000-000000000001'");
    const pristine = await pristineDefaultGuards(invoke);
    const imported = invoke('--import');
    assert.equal(imported.status, 0, imported.stderr);
    assert.deepEqual((await handle.pool.query('SELECT * FROM retention_policy')).rows, pristine.retention);
    assert.deepEqual((await handle.pool.query('SELECT * FROM blacklist_catalog')).rows, pristine.catalog);
    assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, selected === 'empty' ? 0 : 4);
    assert.equal((await handle.pool.query("SELECT id FROM room WHERE kind='GUEST'")).rowCount, selected === 'empty' ? 0 : 48);
    assert.equal((await handle.pool.query('SELECT id FROM bed WHERE active')).rowCount, selected === 'empty' ? 0 : 108);
    process.stdout.write(`${JSON.stringify({ requirements: ['OPS-04', 'OPS-05'], result: 'passed', mode: selected, cases: ['unknown_nonempty_no_ledger_or_marker', 'cli_empty_database_initialize', 'cli_reinitialize_refused', 'changed_stay_settings_preserved', 'changed_team_category_preserved', ...pristine.cases, 'pristine_defaults_preserved', 'explicit_mode_import'], synthetic: true })}\n`);
  } else {
  const first = await bootstrapDevelopment({ connectionString, markerToken });
  assert.equal(first.created, true);
  await verifyMigrations(handle.pool);
  const lastMigration = (await handle.pool.query<{ version: string; filename: string; checksum: string; applied_at: Date }>('SELECT * FROM schema_migration ORDER BY version DESC LIMIT 1')).rows[0];
  assert.ok(lastMigration);
  await handle.pool.query('DELETE FROM schema_migration WHERE version=$1', [lastMigration.version]);
  await assert.rejects(verifyMigrations(handle.pool), /MIGRATION_REQUIRED/u);
  assert.equal((await handle.pool.query('SELECT version FROM schema_migration WHERE version=$1', [lastMigration.version])).rowCount, 0);
  await handle.pool.query('INSERT INTO schema_migration(version,filename,checksum,applied_at) VALUES($1,$2,$3,$4)', [lastMigration.version,lastMigration.filename,lastMigration.checksum,lastMigration.applied_at]);
  assert.deepEqual(await migrateUatDatabase(handle.pool, connectionString, markerToken), []);
  assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, 4);
  assert.equal((await handle.pool.query("SELECT id FROM room WHERE kind='GUEST'")).rowCount, 48);
  assert.equal((await handle.pool.query('SELECT id FROM bed WHERE active')).rowCount, 108);
  assert.equal((await handle.pool.query("SELECT id FROM room WHERE kind='UTILITY'")).rowCount, 3);
  const snapshot = (await handle.pool.query('SELECT id,name,status FROM staff ORDER BY id')).rows;
  await handle.pool.query("UPDATE room SET number='合成已调整房号',version=version+1,tags=ARRAY['合成重启验证'] WHERE id='40000000-0000-4000-8000-000000000001'");
  const inventorySnapshot = (await handle.pool.query('SELECT id,number,version,tags FROM room ORDER BY id')).rows;
  const bedSnapshot = (await handle.pool.query('SELECT id,room_id,label,active FROM bed ORDER BY id')).rows;
  const restart = await restartWithReportAuthorization(connectionString, markerToken);
  assert.equal(restart.created, false);
  assert.deepEqual((await handle.pool.query('SELECT id,name,status FROM staff ORDER BY id')).rows, snapshot);
  assert.deepEqual((await handle.pool.query('SELECT id,number,version,tags FROM room ORDER BY id')).rows, inventorySnapshot);
  assert.deepEqual((await handle.pool.query('SELECT id,room_id,label,active FROM bed ORDER BY id')).rows, bedSnapshot);
  assert.equal((await handle.pool.query("SELECT id FROM audit_event WHERE action='SYNTHETIC_UAT_IMPORT'")).rowCount, 1);
  await assert.rejects(bootstrapDevelopment({ connectionString, markerToken: randomUUID() }), /UAT_MARKER_REQUIRED/u);
  await assert.rejects(migrateUatDatabase(handle.pool, connectionString, randomUUID()), /UAT_MARKER_REQUIRED/u);
  const checksum = (await handle.pool.query<{ checksum: string }>("SELECT checksum FROM schema_migration WHERE version='0001'")).rows[0]?.checksum;
  assert.ok(checksum);
  await handle.pool.query("UPDATE schema_migration SET checksum='tampered' WHERE version='0001'");
  await assert.rejects(bootstrapDevelopment({ connectionString, markerToken }), /MIGRATION_DRIFT/u);
  await assert.rejects(migrateUatDatabase(handle.pool, connectionString, markerToken), /MIGRATION_DRIFT/u);
  await assert.rejects(verifyMigrations(handle.pool), /MIGRATION_DRIFT/u);
  assert.equal((await handle.pool.query<{ checksum: string }>("SELECT checksum FROM schema_migration WHERE version='0001'")).rows[0]?.checksum, 'tampered');
  await handle.pool.query("UPDATE schema_migration SET checksum=$1 WHERE version='0001'", [checksum]);
  process.stdout.write(`${JSON.stringify({ requirements: ['OPS-02', 'OPS-05', 'IAM-02', 'IAM-04', 'RPT-03'], result: 'passed', cases: ['unknown_nonempty_preserved', 'first_bootstrap', 'restart_preserves_staff_and_modified_inventory', 'admin_http_report_role_grant', 'restart_preserves_staff_roles_and_owned_export', 'front_desk_exports_and_housekeeping_revocation_rejects', 'marker_mismatch_rejected', 'checksum_drift_rejected', 'migration_cli_marker_guard', 'runtime_missing_migration_rejected_without_write', 'runtime_drift_rejected_without_write'], synthetic: true })}\n`);
  }
} finally {
  try { await releaseTestLock(lockClient); }
  finally {
    lockClient.release();
    try { await handle.destroy(); } finally { await stopContainer?.(); }
  }
}

/** Only mutates this script's freshly initialized, independently owned fixture database. */
async function pristineDefaultGuards(invoke: (command: string) => { status: number | null; stderr: string }) {
  type RetentionRow = { singleton: boolean; identity_retention_days: number | null; phone_retention_days: number | null;
    export_retention_hours: number; auto_delete_enabled: boolean; version: number; updated_at: Date };
  type CatalogRow = { singleton: boolean; version: number; updated_at: Date };
  const retention = (await handle.pool.query<RetentionRow>('SELECT * FROM retention_policy')).rows;
  const catalog = (await handle.pool.query<CatalogRow>('SELECT * FROM blacklist_catalog')).rows;
  assert.equal(retention.length, 1); assert.equal(catalog.length, 1);
  const originalRetention = retention[0]!, originalCatalog = catalog[0]!;
  const cases: string[] = [];
  const emptyBusiness = async () => {
    assert.equal((await handle.pool.query('SELECT id FROM staff')).rowCount, 0);
    assert.equal((await handle.pool.query('SELECT id FROM room')).rowCount, 0);
    assert.equal((await handle.pool.query("SELECT id FROM audit_event WHERE action='SYNTHETIC_UAT_IMPORT'")).rowCount, 0);
  };
  const refused = async (label: string) => {
    const result = invoke('--import');
    assert.equal(result.status, 1, label);
    assert.equal(result.stderr, 'SYNTHETIC_CLI_FAILED: 请核对合成模式、专用 UAT 空库、迁移和环境标记。\n', label);
    await emptyBusiness();
  };
  const retentionChanges = [
    ['identity_retention', 'UPDATE retention_policy SET identity_retention_days=30'],
    ['phone_retention', 'UPDATE retention_policy SET phone_retention_days=30'],
    ['export_retention', 'UPDATE retention_policy SET export_retention_hours=48'],
    ['retention_version', 'UPDATE retention_policy SET version=2'],
    ['missing_retention', 'DELETE FROM retention_policy'],
  ] as const;
  for (const [label, statement] of retentionChanges) {
    await handle.pool.query(statement);
    const changed = (await handle.pool.query<RetentionRow>('SELECT * FROM retention_policy')).rows;
    try {
      await refused(label);
      assert.deepEqual((await handle.pool.query<RetentionRow>('SELECT * FROM retention_policy')).rows, changed, label);
      assert.deepEqual((await handle.pool.query<CatalogRow>('SELECT * FROM blacklist_catalog')).rows, catalog, label);
      cases.push(label + '_preserved');
    } finally {
      await handle.pool.query('INSERT INTO retention_policy(singleton,identity_retention_days,phone_retention_days,export_retention_hours,auto_delete_enabled,version,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(singleton) DO UPDATE SET identity_retention_days=excluded.identity_retention_days,phone_retention_days=excluded.phone_retention_days,export_retention_hours=excluded.export_retention_hours,auto_delete_enabled=excluded.auto_delete_enabled,version=excluded.version,updated_at=excluded.updated_at',
        [originalRetention.singleton, originalRetention.identity_retention_days, originalRetention.phone_retention_days, originalRetention.export_retention_hours, originalRetention.auto_delete_enabled, originalRetention.version, originalRetention.updated_at]);
    }
  }
  // These states cannot exist under the migration's constraints; prove refusal without weakening them.
  for (const [label, statement] of [
    ['retention_auto_delete_constraint', 'UPDATE retention_policy SET auto_delete_enabled=true'],
    ['retention_singleton_constraint', 'UPDATE retention_policy SET singleton=false'],
  ] as const) {
    await assert.rejects(handle.pool.query(statement), { code: '23514' });
    assert.deepEqual((await handle.pool.query<RetentionRow>('SELECT * FROM retention_policy')).rows, retention);
    await emptyBusiness(); cases.push(label);
  }
  for (const [label, statement] of [
    ['blacklist_catalog_version', 'UPDATE blacklist_catalog SET version=2'],
    ['missing_blacklist_catalog', 'DELETE FROM blacklist_catalog'],
  ] as const) {
    await handle.pool.query(statement);
    const changed = (await handle.pool.query<CatalogRow>('SELECT * FROM blacklist_catalog')).rows;
    try {
      await refused(label);
      assert.deepEqual((await handle.pool.query<CatalogRow>('SELECT * FROM blacklist_catalog')).rows, changed, label);
      assert.deepEqual((await handle.pool.query<RetentionRow>('SELECT * FROM retention_policy')).rows, retention, label);
      cases.push(label + '_preserved');
    } finally {
      await handle.pool.query('INSERT INTO blacklist_catalog(singleton,version,updated_at) VALUES($1,$2,$3) ON CONFLICT(singleton) DO UPDATE SET version=excluded.version,updated_at=excluded.updated_at',
        [originalCatalog.singleton, originalCatalog.version, originalCatalog.updated_at]);
    }
  }
  for (const table of ['retention_policy', 'blacklist_catalog'] as const) {
    const renamed = table + '_owned_missing_fixture';
    await handle.pool.query(`ALTER TABLE "${table}" RENAME TO "${renamed}"`);
    try {
      await refused('missing_' + table + '_table');
      const preserved = (await handle.pool.query<RetentionRow | CatalogRow>(`SELECT * FROM "${renamed}"`)).rows;
      assert.deepEqual(preserved, table === 'retention_policy' ? retention : catalog);
      cases.push('missing_' + table + '_table_preserved');
    } finally { await handle.pool.query(`ALTER TABLE "${renamed}" RENAME TO "${table}"`); }
  }
  assert.deepEqual((await handle.pool.query<RetentionRow>('SELECT * FROM retention_policy')).rows, retention);
  assert.deepEqual((await handle.pool.query<CatalogRow>('SELECT * FROM blacklist_catalog')).rows, catalog);
  return { cases, retention, catalog };
}

/** Exercise existing identities and persisted sessions; no staff or capability re-seed. */
async function restartWithReportAuthorization(connectionString: string, markerToken: string) {
  const { createDevelopmentApplication } = await import('../../../apps/api/src/dev-application.js');
  const origin = 'http://127.0.0.1:5173', frontId = '00000000-0000-4000-8000-000000000002';
  const start = () => createDevelopmentApplication({ connectionString, markerToken, origin, secureCookies: false, developmentKey: 'synthetic-bootstrap-report-authorization-key' });
  let application: Awaited<ReturnType<typeof start>> | undefined;
  type Identity = { cookie: string; csrf: string };
  const read = (path: string, actor: Identity) => application!.app.inject({ url: '/api' + path, headers: { cookie: actor.cookie } });
  const write = (path: string, payload: object, actor: Identity, method: 'POST' | 'PUT' = 'POST', key: string = randomUUID()) => application!.app.inject({ method, url: '/api' + path, payload,
    headers: { cookie: actor.cookie, origin, 'x-csrf-token': actor.csrf, 'idempotency-key': key } });
  const input = { kind: 'USAGE', query: { from: '2025-01-01', to: '2025-01-02', groupBy: 'NONE' } }, key = randomUUID();
  try {
    application = await start();
    async function login(staffId: string): Promise<Identity> {
      const response = await application!.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId } });
      assert.equal(response.statusCode, 201);
      return { cookie: response.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; '), csrf: response.json<{ csrfToken: string }>().csrfToken };
    }
    const admin = await login('00000000-0000-4000-8000-000000000001'), front = await login(frontId);
    assert.equal((await read('/reports/usage?from=2025-01-01&to=2025-01-02&groupBy=NONE', front)).statusCode, 200);
    assert.equal((await write('/reports/exports', input, front)).statusCode, 201);
    assert.equal((await write('/staff/' + frontId + '/access', { enabled: true, roles: ['ADMIN'] }, admin, 'PUT')).statusCode, 200);
    const exported = await write('/reports/exports', input, front, 'POST', key); assert.equal(exported.statusCode, 201);
    const receipt = exported.json<{ key: string; downloadUrl: string }>();
    const roles = await application.runtime.db.selectFrom('staff_role').selectAll().orderBy('staff_id').orderBy('role').execute();
    assert.equal(roles.some(role => role.staff_id === frontId && role.role === 'ADMIN'), true);
    await application.close(); application = undefined;
    const restarted = await bootstrapDevelopment({ connectionString, markerToken });
    application = await start();
    assert.deepEqual(await application.runtime.db.selectFrom('staff_role').selectAll().orderBy('staff_id').orderBy('role').execute(), roles);
    const session = await read('/session', front); assert.equal(session.statusCode, 200);
    assert.equal(session.json<{ capabilities: string[] }>().capabilities.includes('reports.export'), true);
    const recovered = await read('/reports/operations/' + key, front); assert.equal(recovered.statusCode, 200);
    assert.deepEqual(recovered.json(), { state: 'COMPLETED', status: 201, body: receipt });
    assert.equal((await application.app.inject({ url: receipt.downloadUrl, headers: { cookie: front.cookie } })).statusCode, 200);
    assert.equal((await write('/staff/' + frontId + '/access', { enabled: true, roles: ['FRONT_DESK'] }, admin, 'PUT')).statusCode, 200);
    assert.equal((await read('/reports/usage?from=2025-01-01&to=2025-01-02&groupBy=NONE', front)).statusCode, 200);
    assert.equal((await application.app.inject({ url: receipt.downloadUrl, headers: { cookie: front.cookie } })).statusCode, 200);
    assert.equal((await read('/reports/operations/' + key, front)).statusCode, 200);
    assert.equal((await write('/reports/exports', input, front, 'POST', key)).statusCode, 201);
    assert.equal((await write('/staff/' + frontId + '/access', { enabled: true, roles: ['HOUSEKEEPING'] }, admin, 'PUT')).statusCode, 200);
    assert.equal((await read('/reports/usage?from=2025-01-01&to=2025-01-02&groupBy=NONE', front)).statusCode, 403);
    assert.equal((await write('/reports/exports', input, front, 'POST', key)).statusCode, 403);
    assert.equal((await read('/reports/operations/' + key, front)).statusCode, 403);
    assert.equal((await application.app.inject({ url: receipt.downloadUrl, headers: { cookie: front.cookie } })).statusCode, 403);
    assert.equal((await write('/staff/' + frontId + '/access', { enabled: true, roles: ['FRONT_DESK'] }, admin, 'PUT')).statusCode, 200);
    assert.equal(await application.runtime.db.selectFrom('staff_role').select('role').where('staff_id', '=', frontId).executeTakeFirstOrThrow().then(row => row.role), 'FRONT_DESK');
    return restarted;
  } finally { await application?.close(); }
}
