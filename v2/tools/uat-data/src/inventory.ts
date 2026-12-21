import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { sql, type Insertable, type Kysely } from 'kysely';
import type { BedTable, BuildingTable, Database, FloorTable, GenderPolicy, PlanAssetTable, RoomTable, RoomTypeTable } from '@hms/db';

export interface SyntheticInventory {
  buildings: Insertable<BuildingTable>[];
  floors: Insertable<FloorTable>[];
  roomTypes: Insertable<RoomTypeTable>[];
  rooms: Insertable<RoomTable>[];
  beds: Insertable<BedTable>[];
  planAssets: Omit<Insertable<PlanAssetTable>, 'data'>[];
}
const fixtureId = (prefix: number, index: number) => `${prefix}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

function pngChunk(name: string, bytes: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(name, 'ascii'), bytes]);
  let crc = 0xffffffff;
  for (const value of typeAndData) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, typeAndData, checksum]);
}
/** Deterministic synthetic floor paper; no original floor drawing or external asset. */
function createPlanPng(draw?: (rect: (x: number, y: number, w: number, h: number, color: number) => void) => void): Buffer {
  const width = 1000, height = 500;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    for (let x = 0; x < width; x++) {
      const grid = x % 100 === 0 || y % 100 === 0;
      const index = row + 1 + x * 3;
      pixels[index] = grid ? 223 : 249; pixels[index + 1] = grid ? 221 : 247; pixels[index + 2] = grid ? 215 : 241;
    }
  }
  draw?.((x, y, w, h, color) => {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) pixels.writeUIntBE(color, row * (1 + width * 3) + 1 + col * 3, 3);
    }
  });
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
}

export function syntheticFloorPlan(numbers: string[]) {
  if (numbers.length !== 6 || numbers.some(n => !/^\d{3}$/.test(n))) throw new Error('SYNTHETIC_LAYOUT_INVALID');
  const rooms = numbers.map((number, i) => {
    const x = 26 + i % 3 * 320, y = i < 3 ? 20 : 280;
    return { number, x, y, position: { x: (x + 12) / 1000, y: (y + 14) / 500, width: 0.284, height: 0.292 } };
  });
  const png = createPlanPng(rect => {
    rect(12, 220, 976, 60, 0xe2ebe6);
    // 小机型和构建容器不一定安装了字体，直接用点阵标门牌。
    const digits = ['75557','26227','71747','71717','55711','74717','74757','71111','75757','75717'];
    for (const { number, x, y } of rooms) {
      rect(x, y, 308, 200, 0x657a73);
      rect(x + 4, y + 4, 300, 192, 0xfffdf8);
      const door = y < 250 ? 216 : 280;
      rect(x + 126, door, 56, 4, 0xe2ebe6);
      for (const [i, digit] of [...number].entries()) {
        const glyph = digits[Number(digit)]!;
        for (let row = 0; row < 5; row++) for (let col = 0; col < 3; col++) {
          if (Number(glyph[row]) & (4 >> col)) rect(x + 132 + 16 * i + col * 4, y + 168 + row * 4, 4, 4, 0x304c44);
        }
      }
    }
  });
  return { png, rooms };
}
const planData = createPlanPng();

function buildInventory(): SyntheticInventory {
  const result: SyntheticInventory = { buildings: [], floors: [], roomTypes: [], rooms: [], beds: [], planAssets: [] };
  const typeSpecs: ReadonlyArray<{ name: string; beds: number; gender: GenderPolicy }> = [
    { name: '合成单人房', beds: 1, gender: 'ANY' }, { name: '合成男众双人房', beds: 2, gender: 'MALE' },
    { name: '合成女众双人房', beds: 2, gender: 'FEMALE' }, { name: '合成男众四人房', beds: 4, gender: 'MALE' },
    { name: '合成女众四人房', beds: 4, gender: 'FEMALE' },
  ];
  for (const [index, type] of typeSpecs.entries()) {
    result.roomTypes.push({ id: fixtureId(3, index + 1), name: type.name, default_bed_count: type.beds,
      gender_policy: type.gender, reference_price_cents: null });
  }
  const slots = [0, 0, 1, 1, 2, 2, 3, 4] as const;
  for (let buildingIndex = 0; buildingIndex < 3; buildingIndex++) {
    const letter = ['A', 'B', 'C'][buildingIndex] ?? '';
    const buildingId = fixtureId(1, buildingIndex + 1);
    result.buildings.push({ id: buildingId, name: `合成演练${letter}楼`, key_mode: 'MANUAL' });
    for (let floorNumber = 1; floorNumber <= 2; floorNumber++) {
      const ordinal = buildingIndex * 2 + floorNumber;
      const floorId = fixtureId(2, ordinal), assetId = fixtureId(6, ordinal);
      result.planAssets.push({ id: assetId, digest: createHash('sha256').update(planData).digest('hex'),
        content_type: 'image/png', width: 1000, height: 500, created_by: null });
      result.floors.push({ id: floorId, building_id: buildingId, name: `${floorNumber}层`, sort_order: floorNumber, plan_asset_id: assetId });
      for (const [slot, typeIndex] of slots.entries()) {
        const type = typeSpecs[typeIndex];
        if (type === undefined) throw new Error('SYNTHETIC_TYPE_MISSING');
        const roomId = fixtureId(4, buildingIndex * 16 + (floorNumber - 1) * 8 + slot + 1);
        result.rooms.push({ id: roomId, building_id: buildingId, floor_id: floorId, room_type_id: fixtureId(3, typeIndex + 1),
          number: `${letter}${floorNumber}${String(slot + 1).padStart(2, '0')}`, kind: 'GUEST', gender_policy: null,
          lock_code: null, tags: ['合成演练'], map_x: 0.03 + (slot % 4) * 0.24, map_y: slot < 4 ? 0.1 : 0.57,
          map_width: 0.21, map_height: 0.32 });
        for (let number = 1; number <= type.beds; number++) {
          result.beds.push({ id: fixtureId(5, result.beds.length + 1), room_id: roomId, label: `${number}号床`, active: true });
        }
      }
    }
    result.rooms.push({ id: fixtureId(4, 101 + buildingIndex), building_id: buildingId, floor_id: fixtureId(2, buildingIndex * 2 + 1),
      room_type_id: null, number: `${letter}-布草`, kind: 'UTILITY', gender_policy: null, lock_code: null, tags: ['合成演练'],
      map_x: 0.4, map_y: 0.46, map_width: 0.2, map_height: 0.08 });
  }
  return result;
}
export const syntheticInventory: SyntheticInventory = buildInventory();
export function emptySyntheticInventory(): SyntheticInventory {
  return { buildings: [], floors: [], roomTypes: [], rooms: [], beds: [], planAssets: [] };
}
export async function writeSyntheticInventory(db: Kysely<Database>): Promise<void> {
  await db.insertInto('building').values(syntheticInventory.buildings).execute();
  await db.insertInto('plan_asset').values(syntheticInventory.planAssets.map((asset) => ({ ...asset, data: planData }))).execute();
  await db.insertInto('floor').values(syntheticInventory.floors).execute();
  await db.insertInto('room_type').values(syntheticInventory.roomTypes).execute();
  await db.insertInto('room').values(syntheticInventory.rooms).execute();
  await db.insertInto('bed').values(syntheticInventory.beds).execute();
}
/** Called once by a runner after its normal dedicated TEST database guard. */
export async function seedSyntheticInventory(db: Kysely<Database>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const marker = await trx.selectFrom('environment_marker').select('purpose').where('singleton', '=', true).executeTakeFirst();
    if (marker?.purpose !== 'TEST') throw new Error('SYNTHETIC_TEST_MARKER_REQUIRED');
    const tables = ['bed', 'building', 'floor', 'inventory_import_batch', 'plan_asset', 'room', 'room_closure', 'room_type'] as const;
    for (const table of tables) await sql`LOCK TABLE ${sql.id(table)} IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
    for (const table of tables) {
      if (await trx.selectFrom(table).select('id').executeTakeFirst()) throw new Error('SYNTHETIC_INVENTORY_NOT_EMPTY');
    }
    await writeSyntheticInventory(trx);
    await trx.insertInto('audit_event').values({ actor_id: null, action: 'SYNTHETIC_TEST_INVENTORY', entity_type: 'environment',
      entity_id: 'TEST', before_after: { guestRooms: 48, beds: 108, utilityRooms: 3 }, request_id: randomUUID() }).execute();
  });
}
