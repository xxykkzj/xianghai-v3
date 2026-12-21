import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { capabilitiesForRoles, StayHistoryResponseSchema, StayInstantSchema, type StayHistoryRecord, type StayHistorySearch } from '@hms/contracts';
import { businessDateAt, ledgerStatus, maskPhone } from '@hms/domain';
import type { FastifyRequest } from 'fastify';
import { ApiFailure } from './errors.js';
import { authorizePeople, peopleAudit, type PeopleTransaction } from './people-common.js';
import { dateInterval } from './reservation-common.js';
import type { Runtime } from './runtime.js';
import { stayClock } from './stay-common.js';

const cursorSchema = z.tuple([StayInstantSchema, z.string().regex(/^(?:occupant|stay|card_room|card):[0-9a-f-]{36}$/u)]);
function decodeCursor(cursor: string) {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new ApiFailure(400, 'VALIDATION_ERROR', { fields: [{ field: 'after', message: '无效的入住历史游标' }] });
  }
}

type Room = { id: string; building: string; number: string };
type Person = { id: string; name: string; phone: string | null; maskedDocument: string | null };
type Fact = {
  id: string; kind: 'stay' | 'card_only'; event_at: string;
  room_id: string | null; building: string | null; number: string | null;
  stay_id: string | null; occupant_id: string | null; during: string | null; empty_on: string | null;
  reservation_id: string | null; reference: string | null; mode: string | null;
  person: Person | null; check_in: string | null; check_out: string | null; status: string | null;
  previous_stay_id: string | null; previous_occupant_id: string | null; batch_id: string | null;
  cards: unknown[]; next_stay_ids: string[]; next_occupant_ids: string[];
};
type Page = {
  items: Fact[]; people: Person[]; rooms: Room[]; stay_count: number; card_count: number; recipient_match: boolean;
};

function compactRoomText(value: RawBuilder<unknown>) {
  return sql`regexp_replace(${value}, '[[:space:]　]', '', 'g')`;
}
const phoneMasked = ({ phone, ...person }: Person) => ({ ...person, maskedPhone: phone ? maskPhone(phone) : null });
const iso = (value: string | null) => value === null ? null : new Date(value).toISOString();

async function readFacts(db: PeopleTransaction, input: StayHistorySearch, after: ReturnType<typeof decodeCursor> | null) {
  const term = '%' + input.q.replace(/[\\%_]/gu, '\\$&') + '%';
  const byName = Boolean(input.q) && !input.personId && !input.roomId && input.mode !== 'room';
  const compact = input.q.replace(/[\s　]/gu, '').toLowerCase();
  const byRoom = Boolean(input.roomId || (/[^/／]/u.test(compact) && !input.personId && input.mode !== 'person'));
  const roomMatches = input.roomId ? sql`id = ${input.roomId}::uuid` : sql`match_rank < 2`;
  const cursorFilter = after ? sql`(event_at, id) < (${after[0]}::timestamptz, ${after[1]}::text)` : sql`true`;
  const kindFilter = input.kind === 'all' ? sql`true` : sql`kind = ${input.kind}`;
  const personMatch = input.personId ? sql`o.person_id = ${input.personId}::uuid`
    : sql`${byName} and (m.name_snapshot ilike ${term} or p.name ilike ${term})`;
  const from = input.from ?? null, to = input.to ?? null;
  // A room-block stay belongs to the room. Its order's roster alone cannot attest to an individual's stay.
  const { rows: [page] } = await sql<Page>`
    with rooms as (
      select r.id, b.name as building, r.number,
        ${compactRoomText(sql.ref('b.name'))} as building_text,
        ${compactRoomText(sql.ref('r.number'))} as number_text
      from room r join building b on b.id = r.building_id
    ), room_keys as (
      select *, lower(number_text) as short_key, lower(building_text || number_text) as full_key,
        lower(building_text || '/' || number_text) as slash_key,
        lower(building_text || '／' || number_text) as wide_slash_key
      from rooms
    ), ranked_rooms as (
      select *, case when ${compact} in (short_key, full_key, slash_key, wide_slash_key) then 0
        when position(${compact} in short_key) > 0 or position(${compact} in full_key) > 0
          or position(${compact} in slash_key) > 0 or position(${compact} in wide_slash_key) > 0 then 1 else 2 end as match_rank
      from room_keys
    ), matching_rooms as (
      select * from ranked_rooms where ${byRoom} and ${roomMatches}
        and match_rank = (select min(match_rank) from ranked_rooms where ${roomMatches})
    ), stay_details as (
      select s.*, r.mode, r.reference from room_stay s join reservation r on r.id = s.reservation_id
    ), valid_room_stays as (
      select * from stay_details where mode = 'ROOM_BLOCK' and actual_check_in_at is not null
        and status not in ('UNUSED', 'NO_SHOW', 'CANCELLED', 'REPLACED')
    ), lodging as (
      select 'occupant:' || o.id::text as id, s.id as stay_id, o.id as occupant_id, s.room_id, s.reservation_id,
        s.reference, s.mode, o.during, o.empty_on, o.actual_check_in_at as check_in, o.actual_check_out_at as check_out,
        coalesce(o.release_kind, case when o.actual_check_out_at is null then 'IN_HOUSE' else 'CHECKED_OUT' end) as status,
        previous.room_stay_id as previous_stay_id, previous.id as previous_occupant_id, o.person_id,
        jsonb_build_object('id', o.person_id, 'name', m.name_snapshot, 'phone', m.phone_snapshot,
          'maskedDocument', m.document_masked_snapshot) as person, false as recipient_match, (${personMatch}) as person_match
      from stay_details s join room_stay_occupant o on o.room_stay_id = s.id
      join reservation_member m on m.id = o.member_id join person p on p.id = o.person_id
      left join room_stay_occupant previous on previous.id = o.previous_occupant_id
        and previous.release_kind = 'MOVED' and previous.actual_check_in_at is not null
      where s.mode = 'PERSON' and o.actual_check_in_at is not null
        and (o.release_kind is null or o.release_kind in ('CHECKED_OUT', 'MOVED'))
        and ((${personMatch}) or s.room_id in (select id from matching_rooms))
      union all
      select 'stay:' || s.id::text, s.id, null, s.room_id, s.reservation_id, s.reference, s.mode, s.during, s.empty_on,
        s.actual_check_in_at, s.actual_check_out_at, s.status, previous.id, null, null, null,
        coalesce(${byName} and b.recipient_name ilike ${term}, false), false
      from valid_room_stays s left join valid_room_stays previous on previous.id = s.previous_stay_id and previous.status = 'MOVED'
      left join card_batch_room l on l.stay_id = s.id
      left join card_batch b on b.id = l.batch_id
      where (s.room_id in (select id from matching_rooms)
        or (${byName} and b.recipient_name ilike ${term}))
    ), facts as (
      select a.*, 'stay' as kind, l.batch_id, date_trunc('milliseconds', a.check_in) as event_at
      from lodging a left join card_batch_room l on l.stay_id = a.stay_id
      union all
      select case when l.id is null then 'card:' || b.id::text else 'card_room:' || l.id::text end,
        null, null, l.room_id, null, null, null, null, null,
        null, null, null, null, null, null, null, ${byName} and b.recipient_name ilike ${term},
        false, 'card_only', b.id, date_trunc('milliseconds', b.issued_at)
      from card_batch b left join card_batch_room l on l.batch_id = b.id and l.removed_at is null
      where not exists (select 1 from valid_room_stays s where s.id = l.stay_id)
        and ((${byName} and b.recipient_name ilike ${term}) or l.room_id in (select id from matching_rooms))
    ), matching as (
      select * from facts where
        (${from}::date is null or (coalesce(check_out, case when kind = 'stay' then greatest(check_in, now()) else event_at end)
          at time zone 'Asia/Shanghai')::date >= ${from}::date)
        and (${to}::date is null or (event_at at time zone 'Asia/Shanghai')::date <= ${to}::date)
    ), windowed as (
      select * from matching where ${cursorFilter} and ${kindFilter}
      order by event_at desc, id desc limit ${input.limit + 1}
    ), page as (
      select w.*, r.building, r.number,
        coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'printedNumber', c.printed_card_number,
          'issuedAt', c.issued_at, 'state', c.state) order by c.issued_at, c.id) from key_card c
          where c.room_stay_id = w.stay_id), '[]') as cards,
        case when w.occupant_id is null then array(select s.id from valid_room_stays s where w.status = 'MOVED' and s.previous_stay_id = w.stay_id order by s.id)
          else array(select distinct o.room_stay_id from room_stay_occupant o
            where w.status = 'MOVED' and o.previous_occupant_id = w.occupant_id and o.actual_check_in_at is not null
              and (o.release_kind is null or o.release_kind in ('MOVED', 'CHECKED_OUT')) order by o.room_stay_id) end as next_stay_ids,
        array(select o.id from room_stay_occupant o
          where w.status = 'MOVED' and o.previous_occupant_id = w.occupant_id and o.actual_check_in_at is not null
            and (o.release_kind is null or o.release_kind in ('MOVED', 'CHECKED_OUT')) order by o.id) as next_occupant_ids
      from windowed w left join rooms r on r.id = w.room_id
    )
    select coalesce((select jsonb_agg(page order by event_at desc, id desc) from page), '[]') as items,
      coalesce((select jsonb_agg(c.person order by c.event_at desc, c.id desc) from (
        select * from (select distinct on (person_id) person, event_at, id from matching
          where person_match
          order by person_id, event_at desc, id desc) latest order by event_at desc, id desc limit 50
      ) c), '[]') as people,
      coalesce((select jsonb_agg(c order by c.building, c.number, c.id) from (
        select id, building, number from matching_rooms order by building, number, id limit 50
      ) c), '[]') as rooms,
      count(*) filter (where kind = 'stay')::int as stay_count,
      count(*) filter (where kind = 'card_only')::int as card_count,
      coalesce(bool_or(recipient_match), false) as recipient_match
    from matching
  `.execute(db);
  return page!;
}

async function readBatches(db: PeopleTransaction, ids: string[]) {
  if (!ids.length) return new Map<string, NonNullable<StayHistoryRecord['batch']>>();
  const batches = await db.selectFrom('card_batch').select(['id', 'recipient_name', 'team_name', 'issued_at', 'expires_on',
    'card_count', 'returned_count', 'needs_review', 'marked_disabled_in_lock']).where('id', 'in', ids).execute();
  const numbers = await db.selectFrom('card_batch_number').select(['batch_id', 'printed_number'])
    .where('batch_id', 'in', ids).orderBy('position').execute();
  const numbersByBatch = new Map<string, string[]>();
  for (const { batch_id, printed_number } of numbers) {
    if (!printed_number) continue;
    const existing = numbersByBatch.get(batch_id) ?? [];
    existing.push(printed_number);
    numbersByBatch.set(batch_id, existing);
  }
  const today = businessDateAt(await stayClock(db));
  return new Map(batches.map(b => [b.id, {
    id: b.id, recipientName: b.recipient_name, teamName: b.team_name || null, issuedAt: b.issued_at.toISOString(),
    expiresOn: b.expires_on, cardCount: b.card_count, returnedCount: b.returned_count, needsReview: b.needs_review,
    markedDisabledInLock: b.marked_disabled_in_lock, status: ledgerStatus(b.card_count, b.returned_count, b.expires_on, today),
    cardNumbers: numbersByBatch.get(b.id) ?? [],
  }]));
}

export async function searchStayHistory(runtime: Runtime, request: FastifyRequest, input: StayHistorySearch) {
  return runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db => {
    const actor = await authorizePeople(db, request, 'people.read');
    // T01 uses reservations.read for reading card batches.
    if (!capabilitiesForRoles(actor.roles).includes('reservations.read')) throw new ApiFailure(403, 'FORBIDDEN');
    const after = input.after ? decodeCursor(input.after) : null;
    const page = input.q || input.personId || input.roomId ? await readFacts(db, input, after)
      : { people: [], rooms: [], items: [], stay_count: 0, card_count: 0, recipient_match: false };
    const selected = page.items.slice(0, input.limit);
    const batches = await readBatches(db, [...new Set(selected.flatMap(row => row.batch_id ? [row.batch_id] : []))]);
    const hasRoom = page.rooms.length > 0, hasPerson = page.people.length > 0 || page.recipient_match;
    const last = selected.at(-1);
    const result = StayHistoryResponseSchema.parse({
      recognized: hasRoom && hasPerson ? 'mixed' : hasRoom ? 'room' : hasPerson ? 'person' : 'none',
      people: page.people.map(phoneMasked), rooms: page.rooms,
      counts: { stay: page.stay_count, card_only: page.card_count, other: 0 },
      items: selected.map(row => {
        const batch = row.batch_id ? batches.get(row.batch_id) ?? null : null;
        return {
          id: row.id, kind: row.kind, person: row.person ? phoneMasked(row.person) : null,
          room: row.room_id ? { id: row.room_id, building: row.building, number: row.number } : null,
          actualCheckInAt: iso(row.check_in), actualCheckOutAt: iso(row.check_out),
          stay: row.stay_id ? { id: row.stay_id, occupantId: row.occupant_id,
            during: row.during === 'empty' ? { from: row.empty_on, to: row.empty_on } : dateInterval(row.during!) } : null,
          reservation: row.reservation_id ? { id: row.reservation_id, reference: row.reference, mode: row.mode } : null,
          move: row.previous_stay_id || row.previous_occupant_id || row.next_stay_ids.length || row.next_occupant_ids.length ? {
            previousStayId: row.previous_stay_id, previousOccupantId: row.previous_occupant_id,
            nextStayIds: row.next_stay_ids, nextOccupantIds: row.next_occupant_ids,
          } : null,
          batch, cards: row.cards, status: row.status ?? batch?.status ?? null,
        };
      }),
      nextCursor: last && page.items.length > input.limit
        ? Buffer.from(JSON.stringify([iso(last.event_at), last.id])).toString('base64url') : null,
    });
    await peopleAudit(runtime, db, request, actor.id, 'people.stay_history.searched', input.personId ?? actor.id,
      { mode: input.mode, kind: input.kind, hasQuery: Boolean(input.q), count: result.items.length });
    return result;
  });
}
