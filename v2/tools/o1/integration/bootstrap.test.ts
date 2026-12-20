import { randomBytes, randomUUID } from 'node:crypto';
import { expect, inject, it } from 'vitest';
import { createDatabase } from '@hms/db';
import { createApplication } from '../../../apps/api/src/application.js';
import { saveBuilding, saveRoom } from '../../../apps/api/src/inventory-catalog.js';
import { noStayFacts } from '../../../apps/api/src/inventory-facts.js';
import { bootstrapO1 } from '../bootstrap.js';

it('migrates an empty O1 database and retains the administrator and edited room on restart', async () => {
  const name = `hms_uat_o1_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(inject('databaseUrl'));
  const admin = createDatabase(url.href);
  url.pathname = `/${name}`;
  const database = createDatabase(url.href);
  const marker = randomUUID();
  const password = randomBytes(32).toString('hex');
  try {
    await admin.pool.query(`CREATE DATABASE "${name}"`);
    expect(await bootstrapO1(url.href, marker, password)).toBe(true);
    const buildings = await database.db.selectFrom('building').selectAll().execute();
    const rooms = await database.db.selectFrom('room').selectAll().execute();
    expect(buildings).toEqual([expect.objectContaining({ key_mode: 'MANUAL' })]);
    expect(rooms).toEqual([expect.objectContaining({ building_id: buildings[0]!.id, number: '101', lock_code: 'O1-REPLACE-ME' })]);
    const building = buildings[0]!;
    const room = rooms[0]!;
    expect(await database.db.selectFrom('bed').select('room_id').execute()).toEqual([{ room_id: room.id }]);
    expect(await database.db.selectFrom('staff_role').select('role').execute()).toEqual([{ role: 'ADMIN' }]);

    await database.db.transaction().execute(async db => {
      await saveRoom(db, noStayFacts, {
        buildingId: building.id, floorId: room.floor_id, roomTypeId: room.room_type_id, number: room.number,
        kind: 'GUEST', genderPolicyOverride: null, lockCode: 'SYNTHETIC-O1-LOCK', tags: [],
        position: null, expectedVersion: room.version,
      }, room.id);
      await saveBuilding(db, { name: building.name, keyMode: 'DEVICE', expectedVersion: building.version }, building.id);
    });
    expect(await bootstrapO1(url.href, marker, randomBytes(32).toString('hex'))).toBe(false);
    expect(await database.db.selectFrom('building').select(['id', 'key_mode']).execute()).toEqual([{ id: building.id, key_mode: 'DEVICE' }]);
    expect(await database.db.selectFrom('room').select(['id', 'lock_code']).execute()).toEqual([{ id: room.id, lock_code: 'SYNTHETIC-O1-LOCK' }]);
    expect(await database.db.selectFrom('employee_account').select('username').execute()).toEqual([{ username: 'o1-admin' }]);

    const origin = 'https://127.0.0.1.sslip.io';
    const { app, close } = await createApplication({
      connectionString: url.href, databasePurpose: 'uat', markerToken: marker, origin, secureCookies: true, accountsEnabled: true,
    });
    try {
      const response = await app.inject({
        method: 'POST', url: '/api/auth/password/login', payload: { username: 'o1-admin', password },
        headers: { origin, 'idempotency-key': randomUUID() },
      });
      expect(response.statusCode).toBe(201);
      expect(response.cookies).toEqual(expect.arrayContaining([expect.objectContaining({ secure: true, httpOnly: true })]));
    } finally {
      await close();
    }
  } finally {
    try {
      await database.destroy();
      await admin.pool.query(`DROP DATABASE IF EXISTS "${name}"`);
    } finally {
      await admin.destroy();
    }
  }
});
