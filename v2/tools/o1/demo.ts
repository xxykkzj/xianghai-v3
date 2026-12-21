import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { accountNameKey, CreateCardBatchSchema } from '@hms/contracts';
import { businessDateAt, normalizeIdentityDocument } from '@hms/domain';
import { syntheticFloorPlan } from '@hms/uat-data';
import { configuredServices } from '../../apps/api/src/configured-services.js';
import { requiredEnvironment, reportStartupFailure } from '../../apps/api/src/configuration.js';
import { saveFloorPlan } from '../../apps/api/src/inventory-assets.js';
import { saveBuilding, saveFloor, saveRoom, saveRoomType } from '../../apps/api/src/inventory-catalog.js';
import { noStayFacts } from '../../apps/api/src/inventory-facts.js';
import { addBatchRooms } from '../../apps/api/src/ledger-rooms.js';
import { createBatch, returnCards } from '../../apps/api/src/ledger-write.js';
import { commitAllocation } from '../../apps/api/src/reservation-allocation.js';
import type { ReservationTransaction } from '../../apps/api/src/reservation-common.js';
import { insertReservationRecord } from '../../apps/api/src/reservation-orders.js';
import { createRuntime, type Runtime } from '../../apps/api/src/runtime.js';
import { checkOutStays, recordCheckIn } from '../../apps/api/src/stay-operations.js';
import { hashUatPassword } from '../../apps/api/src/uat-password-config.js';
import { demoApprovals } from './demo-approvals.js';

const file = '/demo-accounts.txt';
const today = businessDateAt(new Date());
const day = (offset: number) => businessDateAt(new Date(Date.parse(today + 'T00:00:00+08:00') + offset * 86400000));
const at = (offset: number, hour: number) => new Date(day(offset) + 'T' + hour + ':00:00+08:00');

async function accounts(db: ReservationTransaction) {
  const saved = new Map(readFileSync(file, 'utf8').trim().split('\n').map(line => {
    const [username, password] = line.split(' ');
    return [username, password] as const;
  }));
  const ids: string[] = [];
  for (const [username, name, role] of [
    ['demo-front1', '合成前台一', 'FRONT_DESK'], ['demo-front2', '合成前台二', 'FRONT_DESK'],
    ['demo-clean', '合成保洁员', 'HOUSEKEEPING'], ['demo-admin', '合成验收管理员', 'ADMIN'],
  ] as const) {
    const existing = await db.selectFrom('employee_account').select('staff_id').where('username', '=', username).executeTakeFirst();
    if (existing) {
      ids.push(existing.staff_id);
      continue;
    }
    // 先持久化密码，事务失败后重试仍可使用同一份凭据。
    const password = saved.get(username) ?? randomBytes(24).toString('hex');
    if (!/^[a-f0-9]{48}$/.test(password)) throw new Error('O1_CREDENTIALS_INVALID');
    if (!saved.has(username)) appendFileSync(file, username + ' ' + password + '\n', { flush: true });
    const credential = await hashUatPassword(password), id = randomUUID();
    await db.insertInto('staff').values({ id, name }).execute();
    await db.insertInto('staff_role').values({ staff_id: id, role }).execute();
    await db.insertInto('employee_account').values({
      staff_id: id, username, password_salt: credential.salt, password_hash: credential.hash,
      must_change_password: username === 'demo-front2', display_key: accountNameKey(name), profile_completed: true,
    }).execute();
    ids.push(id);
  }
  return { front: ids[0]!, cleaner: ids[2]!, admin: ids[3]! };
}

function demoFloorPlan(index: number, level: number) {
  return syntheticFloorPlan(Array.from({ length: 6 }, (_, i) =>
    index === 1 && i === 0 ? level + '01' : String(level * 100 + index * 10 + i + 1)));
}

async function refreshDemoPlans(db: ReservationTransaction) {
  // 各层共用无门牌底图。原图、楼层和初始化审计的 now() 相同，后来手工换的图不能覆盖。
  const { png } = demoFloorPlan(0, 1);
  const digest = createHash('sha256').update(png).digest('hex');
  const originalPlans = db.selectFrom('floor as f')
    .innerJoin('plan_asset as p', 'p.id', 'f.plan_asset_id')
    .innerJoin('audit_event as e', 'e.recorded_at', 'f.created_at')
    .where('e.action', '=', 'o1.demo.created').whereRef('p.created_at', '=', 'f.created_at')
    .select('p.id');
  await db.updateTable('plan_asset').set({ data: png, digest })
    .where('id', 'in', originalPlans).where('digest', '!=', digest).execute();
}

async function inventory(db: ReservationTransaction, admin: string) {
  const types: string[] = [];
  for (const [name, defaultBedCount] of [['单人间', 1], ['双人间', 2], ['四人通铺', 4]] as const) {
    const type = await saveRoomType(db, noStayFacts, {
      name: '合成' + name, defaultBedCount, genderPolicy: 'ANY', referencePriceCents: null,
    });
    types.push(type.entityId);
  }
  const rooms: string[][] = [];
  for (const [index, name] of ['合成东楼', '合成西楼', '合成云水寮'].entries()) {
    const { entityId: buildingId } = await saveBuilding(db, { name, keyMode: 'MANUAL' });
    for (let level = 1; level <= (index === 2 ? 3 : 2); level++) {
      const { entityId: floorId } = await saveFloor(db, { buildingId, name: level + ' 层', sortOrder: level });
      const layout = demoFloorPlan(index, level);
      await saveFloorPlan(db, floorId, {
        expectedVersion: 1, filename: 'demo.png', contentBase64: layout.png.toString('base64'),
      }, admin);
      const ids: string[] = [];
      for (const [i, { number, position }] of layout.rooms.entries()) {
        const room = await saveRoom(db, noStayFacts, {
          buildingId, floorId, number, position, roomTypeId: types[i % 3]!, kind: 'GUEST',
          genderPolicyOverride: null, lockCode: null, tags: [i < 3 ? '独立卫浴' : '公共卫浴'],
        });
        ids.push(room.entityId);
      }
      rooms.push(ids);
    }
  }
  return rooms;
}

function syntheticDocument(i: number) {
  const base = '99000019900101' + String(101 + 2 * i);
  const sum = [7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2].reduce((total, weight, n) => total + Number(base[n]) * weight, 0);
  return normalizeIdentityDocument({ type: 'CN_ID', number: base + '10X98765432'[sum % 11] });
}

async function history(db: ReservationTransaction, runtime: Runtime, front: string, cleaner: string, floors: string[][]) {
  for (let i = 0; i < 14; i++) {
    const roomId = floors[i % 7]![i < 7 ? 4 : 5]!;
    const end = i < 8 ? -57 + i * 7 : -1;
    const during = { from: day(end - 2), to: day(end) }, memberId = randomUUID();
    const id = await insertReservationRecord(db, runtime, front, {
      source: 'FRONT_DESK', mode: 'PERSON', during, contact: null, referrer: null, team: null, remarks: '',
      members: [{ id: memberId, personId: null, name: '合成访客' + (i + 1), gender: 'MALE',
        phone: '0000000' + (1000 + i), document: syntheticDocument(i) }],
    });
    const room = await db.selectFrom('room').select('version').where('id', '=', roomId).executeTakeFirstOrThrow();
    await commitAllocation(db, id, 1, [{
      clientId: randomUUID(), roomId, roomVersion: room.version, during, mode: 'PERSON', allocationMode: 'EXCLUSIVE', memberIds: [memberId],
    }], front);
    const stay = await db.selectFrom('room_stay').selectAll().where('reservation_id', '=', id).executeTakeFirstOrThrow();
    const occupants = await db.selectFrom('room_stay_occupant').selectAll().where('room_stay_id', '=', stay.id).execute();
    const arrival = at(end - 2, 15);
    await recordCheckIn(db, id, front, [{ stay, occupants }], { kind: 'NOW' }, arrival, arrival);
    const current = await db.selectFrom('reservation').select('version').where('id', '=', id).executeTakeFirstOrThrow();
    await checkOutStays(db, id, front, {
      expectedVersion: current.version, occurrence: { kind: 'NOW' },
      selections: [{ stayId: stay.id, expectedStayVersion: stay.version + 1, scope: 'ROOM', capacityDisposition: 'RELEASE', returnCardIds: [] }],
    }, at(end, 10));
    const task = db.updateTable('task').where('room_id', '=', roomId).where('type', '=', 'CLEANING').where('status', '=', 'PENDING');
    if (i < 8) await task.set({ status: 'DONE', completed_by: cleaner, completed_at: at(end, 12) }).execute();
    else if (i < 10) await task.set({ status: 'IN_PROGRESS', assignee_id: cleaner }).execute();
    else if (i < 12) await task.set({ description: '待核对：请向前台确认遗留物品已移交。' }).execute();
  }
}

async function ledger(db: ReservationTransaction, runtime: Runtime, actor: string, floors: string[][]) {
  const issue = (name: string, offset: number, roomIds: string[], count: number, extra: object = {}) =>
    createBatch(db, runtime, actor, CreateCardBatchSchema.parse({
      recipientName: '合成' + name, expiresOn: day(offset), cardCount: count, purpose: 'GUEST',
      rooms: roomIds.map(roomId => ({ roomId, gender: 'FEMALE' })), ...extra,
    }));
  await issue('接待组', 3, [floors[0]![0]!, floors[2]![0]!], 2, { headcount: 2, remarks: '东楼和西楼各一间' });
  const batch = await issue('研习班', 1, [floors[0]![2]!], 3, { purpose: 'GUEST_AND_LEADER', headcount: 3 });
  await returnCards(db, actor, batch.entityId, { count: 1, expectedReturnedCount: 0 });
  await issue('访客组', 0, [floors[1]![1]!], 1, { purpose: 'VISITOR' });
  await issue('义工组', 2, [floors[0]![2]!], 1, { registerOnly: true, remarks: '房号与研习班重复，待前台核对' });
  await issue('共修团', 5, [], 8, { teamName: '合成周末共修团', headcount: 16 });
  await issue('香道班', 4, [floors[4]![2]!, floors[5]![2]!], 4, { teamName: '合成香道班', headcount: 7 });
  await issue('摄影组', 2, [floors[6]![1]!], 2, { headcount: 2 });
  await db.insertInto('card_batch').values({
    id: randomUUID(), source: 'IMPORT', import_fingerprint: createHash('sha256').update('o1-demo-import').digest('hex'),
    imported_issuer_name: '合成旧表经办员', recipient_name: '合成文宣组', issued_by: actor, issued_at: at(-3, 14),
    card_count: 2, expires_on: day(-2), purpose: 'GUEST', team_name: '合成文宣组', headcount: null, remarks: '合成旧表备注：房号未填',
  }).execute();
  // 按当时的制卡日占房，今天补录过期批次只会登记、不建住宿段。
  const id = randomUUID(), expiresOn = day(-1), issued = at(-3, 16);
  const input = CreateCardBatchSchema.parse({
    recipientName: '合成书画班', expiresOn, purpose: 'GUEST', cardCount: 2, rooms: [{ roomId: floors[3]![1]!, gender: 'MALE' }],
  });
  await db.insertInto('card_batch').values({
    id, recipient_name: input.recipientName, issued_by: actor, issued_at: issued, expires_on: expiresOn,
    card_count: input.cardCount, purpose: input.purpose, team_name: '合成书画班', headcount: 2, remarks: '尚未交卡',
  }).execute();
  await addBatchRooms(db, runtime, actor, { id, expiresOn, rooms: [] }, input, issued);
}

async function appendDemo() {
  const connectionString = requiredEnvironment('DATABASE_URL');
  if (new URL(connectionString).pathname !== '/hms_uat_o1' || requiredEnvironment('V2_DATABASE_PURPOSE') !== 'uat') {
    throw new Error('O1_UAT_REQUIRED');
  }
  const runtime = await createRuntime({
    ...configuredServices(), connectionString, databasePurpose: 'uat', markerToken: requiredEnvironment('V2_ENVIRONMENT_MARKER'),
    origin: requiredEnvironment('V2_ORIGIN'), secureCookies: true,
  });
  try {
    await runtime.db.transaction().execute(async db => {
      await db.selectFrom('environment_marker').select('purpose').where('purpose', '=', 'UAT').forUpdate().executeTakeFirstOrThrow();
      await db.selectFrom('audit_event').select('id').where('action', '=', 'o1.inventory.room.created').executeTakeFirstOrThrow();
      const seeded = await db.selectFrom('audit_event').select('entity_id').where('action', '=', 'o1.demo.created').executeTakeFirst();
      if (seeded) {
        if (!process.argv.includes('--approvals-only')) await refreshDemoPlans(db);
        await demoApprovals(db, runtime, seeded.entity_id, day);
        return;
      }
      if (process.argv.includes('--approvals-only')) return;
      const { front, cleaner, admin } = await accounts(db);
      const floors = await inventory(db, admin);
      await history(db, runtime, front, cleaner, floors);
      await ledger(db, runtime, front, floors);
      await demoApprovals(db, runtime, front, day);
      await db.insertInto('audit_event').values({
        actor_id: null, action: 'o1.demo.created', entity_type: 'staff', entity_id: front,
        before_after: { rooms: floors.flat().length, floors: floors.length }, request_id: randomUUID(),
      }).execute();
    });
  } finally {
    await runtime.close();
  }
}

try { await appendDemo(); } catch { reportStartupFailure(); }
