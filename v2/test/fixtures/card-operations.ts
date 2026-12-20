import { randomUUID } from 'node:crypto';
import { BuildingResponseSchema, DraftResponseSchema, FloorResponseSchema, ReservationResponseSchema, RoomResponseSchema, RoomTypeResponseSchema, SessionResponseSchema } from '@hms/contracts';
import type { createDevelopmentApplication } from '../../apps/api/src/dev-application.js';
import { syntheticCardIdentityFixture } from '../../apps/web/e2e/card-fixtures.js';

type App = Awaited<ReturnType<typeof createDevelopmentApplication>>;
const origin = 'http://127.0.0.1:5173', admin = '00000000-0000-4000-8000-000000000001';

export async function prepareCardOperationsFixtures(app: App) {
  const marker = await app.runtime.db.selectFrom('environment_marker').select('purpose').executeTakeFirstOrThrow();
  if (marker.purpose !== 'TEST') throw new Error('M8_E2E_TEST_DATABASE_REQUIRED');
  const logged = await app.app.inject({ method: 'POST', url: '/api/dev/login', headers: { origin, 'idempotency-key': randomUUID() }, payload: { staffId: admin } });
  if (logged.statusCode !== 201) throw new Error('M8_E2E_ADMIN_LOGIN_FAILED');
  const cookie = logged.cookies.map(item => `${item.name}=${item.value}`).join('; ');
  const csrf = SessionResponseSchema.parse(logged.json()).csrfToken;
  async function write(url: string, payload: object, method: 'POST' | 'PUT' = 'POST'): Promise<unknown> {
    const result = await app.app.inject({ method, url, payload, headers: { origin, cookie, 'x-csrf-token': csrf, 'idempotency-key': randomUUID() } });
    if (result.statusCode < 200 || result.statusCode >= 300) throw new Error(`M8_E2E_SETUP_FAILED:${url}:${result.statusCode}`);
    return result.json<unknown>();
  }
  for (const browser of ['chromium', 'msedge']) {
    const identity = syntheticCardIdentityFixture(browser);
    const existing = await app.runtime.db.selectFrom('key_card').select('id').where('id', 'in', [identity.deviceId, identity.legacyId]).execute();
    if (existing.length === 2) continue;
    if (existing.length !== 0) throw new Error('M8_E2E_INCOMPLETE_CARD_FIXTURE');
    const building = BuildingResponseSchema.parse(await write('/api/buildings', { name: `合成卡面核对 ${browser}`, keyMode: 'MANUAL' })).building;
    const floor = FloorResponseSchema.parse(await write('/api/floors', { buildingId: building.id, name: '合成一层', sortOrder: 1 })).floor;
    const type = RoomTypeResponseSchema.parse(await write('/api/room-types', { name: `合成卡面房型 ${browser}`, defaultBedCount: 1, genderPolicy: 'ANY', referencePriceCents: null })).roomType;
    const room = RoomResponseSchema.parse(await write('/api/rooms', { buildingId: building.id, floorId: floor.id, roomTypeId: type.id, kind: 'GUEST', number: `合成卡面 ${browser}`, bedCount: 1, genderPolicyOverride: null, lockCode: null, tags: [], position: null })).room;
    const draftId = randomUUID(), memberId = randomUUID();
    const draft = DraftResponseSchema.parse(await write(`/api/reservation-drafts/${draftId}`, { expectedVersion: 0, payload: { source: 'FRONT_DESK', mode: 'PERSON', during: { from: '2097-06-01', to: '2097-06-03' }, contact: null, referrer: null, remarks: '仅合成已有卡展示与补填，不代表设备发卡', members: [{ id: memberId, personId: null, name: `合成卡面访客 ${browser}`, gender: 'MALE', phone: null, document: { action: 'CLEAR' } }] } }, 'PUT')).draft;
    const created = ReservationResponseSchema.parse(await write('/api/reservations', { draftId, draftVersion: draft.version })).reservation;
    const placed = ReservationResponseSchema.parse(await write(`/api/reservations/${created.id}/allocation/commit`, { expectedVersion: created.version, placements: [{ clientId: randomUUID(), roomId: room.id, roomVersion: room.version, during: created.during, mode: 'PERSON', allocationMode: 'EXCLUSIVE', memberIds: [memberId] }] })).reservation;
    const stay = placed.stays[0];
    if (!stay) throw new Error('M8_E2E_STAY_MISSING');
    await app.runtime.db.transaction().execute(async tx => {
      const common = { room_stay_id: stay.id, room_id: room.id, valid: '[2097-06-01T00:00:00+08:00,2097-06-03T12:00:00+08:00)', issue_kind: 'NEW' as const };
      await tx.insertInto('key_card').values([
        { ...common, id: identity.deviceId, source: 'DEVICE', chip_serial: identity.chipSerial, issued_by: admin },
        { ...common, id: identity.legacyId, source: 'MANUAL', serial: identity.legacySerial },
      ]).execute();
      await tx.insertInto('audit_event').values({ actor_id: admin, action: 'SYNTHETIC_M8_CARD_UI_FIXTURE', entity_type: 'environment', entity_id: 'TEST', before_after: { browser, cardIds: [identity.deviceId, identity.legacyId], scope: 'DISPLAY_AND_PRINTED_NUMBER_ONLY' }, request_id: randomUUID() }).execute();
    });
  }
}
