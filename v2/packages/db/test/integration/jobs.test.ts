import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { PgBoss, fromKysely } from 'pg-boss';
import { createDatabase } from '../../src/index.js';

const handle = createDatabase(inject('databaseUrl'));
const boss = new PgBoss({ connectionString: inject('databaseUrl'), schema: 'm0_jobs', migrate: false, supervise: false, schedule: false });
const queue = `db-test-${randomUUID()}`;
boss.on('error', (error: Error) => { throw new Error(`JOB_TEST_ERROR: ${error.name}`); });
beforeAll(async () => { await boss.start(); await boss.createQueue(queue, { retryLimit: 0 }); });
afterAll(async () => { await boss.stop(); await handle.destroy(); });

it('INV-H OPS-01 the actual pg-boss Kysely adapter rolls back jobs, outbox and audit together', async () => {
  const id = randomUUID();
  await expect(handle.db.transaction().execute(async (trx) => {
    await trx.insertInto('outbox').values({ id, topic: queue, payload: {}, last_error: null, completed_at: null }).execute();
    await trx.insertInto('audit_event').values({ actor_id: null, action: 'ROLLBACK_PROBE', entity_type: 'outbox', entity_id: id, before_after: {}, request_id: id }).execute();
    await boss.send(queue, { outboxId: id }, { db: fromKysely(trx) });
    throw new Error('INTENTIONAL_ROLLBACK');
  })).rejects.toThrow('INTENTIONAL_ROLLBACK');
  expect(await handle.db.selectFrom('outbox').selectAll().where('id', '=', id).execute()).toEqual([]);
  expect(await handle.db.selectFrom('audit_event').selectAll().where('entity_id', '=', id).execute()).toEqual([]);
  expect((await handle.pool.query('SELECT id FROM m0_jobs.job WHERE data->>\'outboxId\'=$1', [id])).rows).toEqual([]);
});

it('INV-H actual adapter commits a job that survives a worker restart', async () => {
  const id = randomUUID();
  await handle.db.transaction().execute(async (trx) => {
    await trx.insertInto('outbox').values({ id, topic: queue, payload: {}, last_error: null, completed_at: null }).execute();
    await boss.send(queue, { outboxId: id }, { db: fromKysely(trx) });
  });
  await boss.stop();
  await boss.start();
  const jobs = await boss.fetch<{ outboxId: string }>(queue);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]?.data.outboxId).toBe(id);
  const job = jobs[0];
  if (!job) throw new Error('Expected committed job');
  await boss.complete(queue, job.id);
});
