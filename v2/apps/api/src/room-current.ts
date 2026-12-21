import { sql } from 'kysely';
import { RoomCurrentSchema, type RoomCurrent } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';
import type { InventoryDatabase } from './inventory-common.js';

// 只在房间详情读取，避免客人资料进入楼层摘要、任务或房源写入回执。
export async function roomCurrent(db: InventoryDatabase, roomId: string): Promise<RoomCurrent> {
  const cleaning = await db.selectFrom('task as t').leftJoin('staff as a', 'a.id', 't.assignee_id')
    .select(['t.id', 't.status', 'a.name as assignee'])
    .where('t.room_id', '=', roomId).where('t.type', '=', 'CLEANING')
    .where('t.status', 'in', ['PENDING', 'IN_PROGRESS']).executeTakeFirst();

  // 只登记不占房的批次也可能有相同的 room_id，必须匹配当前住宿段。
  const rows = await db.selectFrom('room_stay as s')
    .leftJoin('team as t', 't.reservation_id', 's.reservation_id')
    .leftJoin('card_batch_room as l', join => join.onRef('l.stay_id', '=', 's.id')
      .onRef('l.room_id', '=', 's.room_id').on('l.removed_at', 'is', null))
    .leftJoin('card_batch as b', 'b.id', 'l.batch_id')
    .select(['s.id', 't.name as team', 'b.id as batchId', 'b.recipient_name', 'b.team_name',
      'b.expires_on', 'b.card_count', 'b.returned_count', 'b.issued_at',
      sql<string | null>`upper(s.during)::text`.as('departureOn'),
      sql<string[]>`array(select m.name_snapshot from room_stay_occupant o
        join reservation_member m on m.id = o.member_id
        where o.room_stay_id = s.id and o.active and o.actual_check_in_at is not null
          and o.actual_check_out_at is null order by m.name_snapshot)`.as('occupants'),
      sql<string[]>`array(select building.name || ' ' || room.number from card_batch_room link
        join room on room.id = link.room_id join building on building.id = room.building_id
        where link.batch_id = b.id and link.removed_at is null order by building.name, room.number)`.as('rooms')])
    .where('s.room_id', '=', roomId).where('s.status', '=', 'IN_HOUSE')
    .where('s.actual_check_in_at', 'is not', null).where('s.actual_check_out_at', 'is', null)
    .orderBy('s.actual_check_in_at').orderBy('s.id').execute();

  return RoomCurrentSchema.parse({
    cleaning: cleaning ? { ...cleaning, assignee: cleaning.assignee && redactSensitiveText(cleaning.assignee) } : null,
    stays: rows.map(row => ({
      id: row.id, departureOn: row.departureOn, occupants: row.occupants.map(name => redactSensitiveText(name)),
      teamName: redactSensitiveText(row.team_name || row.team || ''),
      batch: row.batchId ? {
        id: row.batchId, recipientName: redactSensitiveText(row.recipient_name ?? ''), expiresOn: row.expires_on,
        cardCount: row.card_count, returnedCount: row.returned_count, issuedAt: row.issued_at?.toISOString(), rooms: row.rooms,
      } : null,
    })),
  });
}
