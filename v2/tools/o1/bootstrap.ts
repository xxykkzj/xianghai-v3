import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { AccountPasswordSchema } from '@hms/contracts';
import { createDatabase, migrateEnvironmentDatabase } from '@hms/db';
import { inspectDatabaseUrl } from '@hms/db/safety';
import { initializeUatEnvironment } from '@hms/uat-data';
import { bootstrapAccount } from '../../apps/api/src/account-provisioning.js';
import { requiredEnvironment, reportStartupFailure } from '../../apps/api/src/configuration.js';
import { saveBuilding, saveFloor, saveRoom, saveRoomType } from '../../apps/api/src/inventory-catalog.js';
import { noStayFacts } from '../../apps/api/src/inventory-facts.js';

const username = 'o1-admin';
const roomCreated = 'o1.inventory.room.created';

export async function bootstrapO1(connectionString: string, markerToken: string, password: string): Promise<boolean> {
  inspectDatabaseUrl(connectionString, 'uat');
  const database = createDatabase(connectionString);
  try {
    const client = await database.pool.connect();
    try {
      // Serialize initial migration and seeding across runners targeting this database.
      await client.query("SELECT pg_advisory_lock(hashtextextended('hms.o1.bootstrap', 0))");
      const result = await client.query<{ exists: boolean }>("SELECT to_regclass('public.environment_marker') IS NOT NULL AS exists");
      if (result.rows[0]?.exists) {
        await migrateEnvironmentDatabase(database.pool, connectionString, 'uat', markerToken);
      } else {
        await initializeUatEnvironment({ connectionString, markerToken });
      }

      await database.db.transaction().execute(async (db) => {
        // Retain on-site edits, including a substituted lock code and the switch to device mode.
        if (await db.selectFrom('audit_event').select('id').where('action', '=', roomCreated).executeTakeFirst()) return;
        const building = await saveBuilding(db, { name: 'O1 合成测试楼', keyMode: 'MANUAL' });
        const floor = await saveFloor(db, { buildingId: building.entityId, name: '1 层', sortOrder: 1 });
        const roomType = await saveRoomType(db, noStayFacts, {
          name: 'O1 合成单人间', defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null,
        });
        const room = await saveRoom(db, noStayFacts, {
          buildingId: building.entityId, floorId: floor.entityId, roomTypeId: roomType.entityId,
          number: '101', kind: 'GUEST', genderPolicyOverride: null, lockCode: 'O1-REPLACE-ME', tags: [], position: null,
        });
        const requestId = randomUUID();
        await db.insertInto('audit_event').values([building, floor, roomType, room].map(change => ({
          actor_id: null, action: `o1.inventory.${change.entityType}.created`,
          entity_type: change.entityType, entity_id: change.entityId, before_after: change.beforeAfter, request_id: requestId,
        }))).execute();
      });

      if (await database.db.selectFrom('employee_account').select('staff_id').where('username', '=', username).executeTakeFirst()) return false;
      await bootstrapAccount(database.db, { username, password, name: 'O1 合成管理员', roles: ['ADMIN'] });
      return true;
    } finally {
      try { await client.query('SELECT pg_advisory_unlock_all()'); }
      finally { client.release(); }
    }
  } finally {
    await database.destroy();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const password = AccountPasswordSchema.parse(readFileSync(0, 'utf8').trim());
    const created = await bootstrapO1(requiredEnvironment('DATABASE_URL'), requiredEnvironment('V2_ENVIRONMENT_MARKER'), password);
    console.log(created ? 'O1_ADMIN_CREATED' : 'O1_ADMIN_EXISTS');
  } catch {
    reportStartupFailure();
  }
}
