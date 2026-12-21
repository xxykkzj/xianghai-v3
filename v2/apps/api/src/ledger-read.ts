import { sql, type Selectable } from 'kysely';
import type { Database } from '@hms/db';
import { CardBatchListSchema, type CardBatch, type CardBatchQuery } from '@hms/contracts';
import { businessDateAt, ledgerStatus } from '@hms/domain';
import type { ReservationTransaction } from './reservation-common.js';
import { stayClock } from './stay-common.js';
import { ApiFailure } from './errors.js';

type BatchRow = Selectable<Database['card_batch']> & { issuer: string; revokedAt: Date | null };

function batches(db: ReservationTransaction) {
  return db.selectFrom('card_batch as b').innerJoin('staff as s', 's.id', 'b.issued_by')
    .leftJoin('approval_inbox as a', 'a.id', 'b.approval_inbox_id');
}

async function hydrate(db: ReservationTransaction, rows: BatchRow[], today: string): Promise<CardBatch[]> {
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const links = await db.selectFrom('card_batch_room as l')
    .innerJoin('room as r', 'r.id', 'l.room_id').innerJoin('building as b', 'b.id', 'r.building_id')
    .leftJoin('room_stay as s', 's.id', 'l.stay_id')
    .select(['l.batch_id', 'l.id as linkId', 'l.room_id as roomId', 'r.number as roomNumber', 'b.name as buildingName',
      'l.stay_id as stayId', 's.version as stayVersion', 's.reservation_id as reservationId', 's.gender_key as gender',
      's.status as stayStatus', 's.actual_check_in_at as checkedInAt', 's.actual_check_out_at as checkedOutAt'])
    .where('l.batch_id', 'in', ids).where('l.removed_at', 'is', null)
    .orderBy('b.name').orderBy('r.number').execute();
  const numbers = await db.selectFrom('card_batch_number').selectAll()
    .where('batch_id', 'in', ids).orderBy('position').execute();
  const roomsByBatch = new Map<string, CardBatch['rooms']>();
  const cardsByBatch = new Map<string, CardBatch['cardNumbers']>();
  for (const row of rows) {
    roomsByBatch.set(row.id, []);
    cardsByBatch.set(row.id, []);
  }
  for (const { batch_id, stayStatus, checkedInAt, checkedOutAt, ...room } of links) {
    roomsByBatch.get(batch_id)!.push({
      ...room, canDepart: stayStatus === 'IN_HOUSE' && checkedInAt !== null && checkedOutAt === null,
      departed: checkedOutAt !== null && stayStatus !== 'UNUSED',
    });
  }
  for (const card of numbers) cardsByBatch.get(card.batch_id)!.push(card.printed_number);
  return rows.map(row => ({
    approvalInboxId: row.approval_inbox_id, approvalRevoked: row.revokedAt !== null && row.returned_count < row.card_count,
    arrivalOn: row.arrival_on, departureOn: row.departure_on,
    id: row.id, recipientName: row.recipient_name, headcount: row.headcount, cardCount: row.card_count,
    expiresOn: row.expires_on, purpose: row.purpose, teamName: row.team_name, remarks: row.remarks,
    issuedBy: row.issued_by, issuedByName: row.imported_issuer_name ?? row.issuer, issuedAt: row.issued_at.toISOString(),
    returnedCount: row.returned_count, markedDisabledInLock: row.marked_disabled_in_lock,
    manualFallback: row.manual_fallback, needsReview: row.needs_review, source: row.source,
    ...(row.source === 'IMPORT' ? { withdrawnRoomTokens: row.imported_withdrawn_rooms } : {}),
    status: ledgerStatus(row.card_count, row.returned_count, row.expires_on, today),
    rooms: roomsByBatch.get(row.id)!,
    cardNumbers: cardsByBatch.get(row.id)!,
  }));
}

export async function loadBatch(db: ReservationTransaction, id: string, today: string) {
  const row = await batches(db).selectAll('b').select(['s.name as issuer', 'a.revoked_at as revokedAt'])
    .where('b.id', '=', id).forUpdate('b').executeTakeFirst();
  if (!row) throw new ApiFailure(404, 'NOT_FOUND');
  return (await hydrate(db, [row], today))[0]!;
}

export async function listBatches(db: ReservationTransaction, input: CardBatchQuery) {
  const today = businessDateAt(await stayClock(db));
  let query = batches(db);
  if (input.batchId) query = query.where('b.id', '=', input.batchId);
  if (input.status === 'returned') query = query.whereRef('b.returned_count', '=', 'b.card_count');
  else if (input.status !== 'all') query = query.whereRef('b.returned_count', '<', 'b.card_count');
  if (input.status === 'overdue') query = query.where('b.expires_on', '<', today);
  if (input.purpose) query = query.where('b.purpose', '=', input.purpose);
  if (input.expiresFrom) query = query.where('b.expires_on', '>=', input.expiresFrom);
  if (input.expiresTo) query = query.where('b.expires_on', '<=', input.expiresTo);
  if (input.q) {
    const term = '%' + input.q.replace(/[\\%_]/gu, '\\$&') + '%';
    const compact = input.q.replace(/[\s/／]+/gu, '');
    const compactTerm = compact ? '%' + compact.replace(/[\\%_]/gu, '\\$&') + '%' : null;
    query = query.where(eb => eb.or([
      eb('b.recipient_name', 'ilike', term), eb('b.team_name', 'ilike', term),
      eb.exists(eb.selectFrom('card_batch_room as l')
        .innerJoin('room as r', 'r.id', 'l.room_id')
        .innerJoin('building as bld', 'bld.id', 'r.building_id')
        .select('l.id').whereRef('l.batch_id', '=', 'b.id').where('l.removed_at', 'is', null)
        .where(roomEb => roomEb.or([
          roomEb('r.number', 'ilike', term),
          roomEb('bld.name', 'ilike', term),
          // 忽略空格和斜杠后匹配“楼栋+房号”，兼容“东楼/102”“东楼102”等输入。
          ...(compactTerm
            ? [sql<boolean>`regexp_replace(${sql.ref('bld.name')} || ${sql.ref('r.number')}, '[[:space:]　/／]+', '', 'g') ilike ${compactTerm}`]
            : []),
        ]))),
    ]));
  }
  const { total } = await query.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow();
  const { page, pageSize } = input;
  const rows = await query.selectAll('b').select(['s.name as issuer', 'a.revoked_at as revokedAt']).orderBy('b.issued_at', 'desc').orderBy('b.id', 'desc')
    .limit(pageSize).offset((page - 1) * pageSize).execute();
  return CardBatchListSchema.parse({ items: await hydrate(db, rows, today), total, page, pageSize });
}
