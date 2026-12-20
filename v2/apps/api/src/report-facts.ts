import { sql } from 'kysely';
import { loadUnallocatedArrivals } from './report-pending-facts.js';
import { businessDateAt, type ReportFacts } from '@hms/domain';
import type { ReportRangeQuery } from '@hms/contracts';
import type { ReservationDatabase } from './reservation-common.js';
import { historicalInterval } from './stay-common.js';
import { ApiFailure } from './errors.js';
import { emptyActivity, type InventoryFactsSource, type InventoryActivity } from './inventory-facts.js';

export interface ReportFactFilter { buildingId?: string | undefined; from: string; to: string; stateDate: string; includeInventory?: boolean; source?: ReportRangeQuery['source']; teamCategoryId?: string | undefined }
/** The caller owns a repeatable-read transaction; neither guest names nor identity documents are selected. */
export async function loadReportFacts(db: ReservationDatabase, inventoryFacts: InventoryFactsSource, filter: ReportFactFilter): Promise<ReportFacts> {
  const asOf = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  const unallocatedArrivals=filter.includeInventory!==false&&filter.stateDate===businessDateAt(asOf)?await loadUnallocatedArrivals(db,filter.stateDate):[];
  const includePlannedDepartures = filter.includeInventory !== false && filter.stateDate >= businessDateAt(asOf);
  let roomQuery = db.selectFrom('room as room').innerJoin('building as building', 'building.id', 'room.building_id')
    .innerJoin('floor as floor', 'floor.id', 'room.floor_id')
    .select(['room.id', 'room.number', 'room.kind', 'room.building_id', 'room.floor_id', 'room.archived_at',
      'building.archived_at as building_archived', 'floor.archived_at as floor_archived']);
  if (filter.buildingId) roomQuery = roomQuery.where('room.building_id', '=', filter.buildingId);
  const rooms = await roomQuery.orderBy('room.id').limit(10001).execute();
  if (rooms.length > 10000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  const roomIds = rooms.map(room => room.id);
  if (!roomIds.length) return { rooms: [], stays: [], occupants: [], unallocatedArrivals, asOf: asOf.toISOString() };
  let stayQuery = db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id')
      .innerJoin('room as room', 'room.id', 's.room_id').leftJoin('team as t', 't.reservation_id', 'r.id')
      .select(['s.id', 's.reservation_id', 's.room_id', 's.status', 's.active', 's.exclusive', 's.during', 's.empty_on',
        's.actual_check_in_at', 's.actual_check_out_at', 's.capacity_retained', 's.previous_stay_id',
        'r.reference', 'r.source', 'r.mode', 't.category_id', 't.category_name_snapshot', 'room.number'])
      .where('s.room_id', 'in', roomIds)
      .where(eb => eb.or([
        sql<boolean>`s.during && daterange(${filter.from}::date, ${filter.to}::date, '[)')`,
        // A planned departure (today or future) is an event at the exclusive plan end, outside the occupancy window.
        ...(includePlannedDepartures ? [eb.and([eb('s.active', '=', true), sql<boolean>`upper(s.during) = ${filter.stateDate}::date`])] : []),
        eb.and([eb('s.actual_check_in_at', '<', new Date(`${filter.to}T00:00:00+08:00`)),
          eb.or([eb('s.actual_check_out_at', 'is', null), eb('s.actual_check_out_at', '>=', new Date(`${filter.from}T00:00:00+08:00`))])]),
      ])).orderBy('s.id').limit(20001);
  if (filter.source) stayQuery = stayQuery.where('r.source', '=', filter.source);
  if (filter.teamCategoryId) stayQuery = stayQuery.where('t.category_id', '=', filter.teamCategoryId);
  const [beds, closures, activities, stays] = await Promise.all([
    filter.includeInventory === false ? [] : db.selectFrom('bed').select(['id', 'room_id']).where('room_id', 'in', roomIds).where('active', '=', true).limit(100001).execute(),
    filter.includeInventory === false ? [] : db.selectFrom('room_closure').select(['room_id', 'type', 'active', sql<string>`lower(during)::text`.as('start_date'), sql<string>`upper(during)::text`.as('end_date')])
      .where('room_id', 'in', roomIds).where(sql<boolean>`during && daterange(${filter.from}::date, ${filter.to}::date, '[)')`).limit(100001).execute(),
    filter.includeInventory === false ? new Map<string, InventoryActivity>() : inventoryFacts(db, roomIds, { from: filter.from, to: filter.to, maxRows: 20000 }),
    stayQuery.execute(),
  ]);
  if (beds.length > 100000 || closures.length > 100000 || stays.length > 20000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  const stayIds = stays.map(stay => stay.id);
  const occupants = stayIds.length ? await db.selectFrom('room_stay_occupant').select(['id', 'room_stay_id', 'member_id', 'person_id', 'bed_id',
    'during', 'empty_on', 'actual_check_in_at', 'actual_check_out_at', 'active', 'release_kind', 'previous_occupant_id'])
    .where('room_stay_id', 'in', stayIds).orderBy('id').limit(100001).execute() : [];
  if (occupants.length > 100000) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
  const bedCounts = new Map<string, number>();
  for (const bed of beds) { const roomId = bed.room_id; bedCounts.set(roomId, (bedCounts.get(roomId) ?? 0) + 1); }
  const closuresByRoom = new Map<string, Array<(typeof closures)[number]>>();
  for (const closure of closures) {
    const roomId = closure.room_id, group = closuresByRoom.get(roomId);
    if (group) group.push(closure); else closuresByRoom.set(roomId, [closure]);
  }
  const day = filter.stateDate, today = businessDateAt(asOf);
  return {
    asOf: asOf.toISOString(),unallocatedArrivals,
    rooms: rooms.map(room => {
      const activity = activities.get(room.id) ?? emptyActivity();
      const bedCount = bedCounts.get(room.id) ?? 0, roomClosures = closuresByRoom.get(room.id) ?? [];
      return {
        id: room.id, number: room.number, buildingId: room.building_id, floorId: room.floor_id, kind: room.kind,
        bedCount,
        archived: room.archived_at !== null || room.building_archived !== null || room.floor_archived !== null,
        maintenanceClosures: roomClosures.filter(closure => closure.type === 'MAINTENANCE').map(closure => ({ from: closure.start_date, to: closure.end_date, active: closure.active })),
        facts: {
          kind: room.kind, bedCount,
          closures: roomClosures.map(closure => ({ from: closure.start_date, to: closure.end_date, active: closure.active })),
          occupancies: day <= today && activity.actualOccupancies ? activity.actualOccupancies : activity.uses.filter(use => use.status === 'IN_HOUSE').map(use => ({
            from: day <= today ? use.actualStartDate ?? use.startDate : use.startDate,
            to: day <= today && use.actualStartDate ? use.actualEndDate ?? null : use.endDate,
            people: use.people, occupiedBeds: use.occupiedBeds, heldBeds: use.heldBeds, unknownReason: use.unknownReason,
          })),
          reservations: activity.uses.filter(use => use.status === 'RESERVED' && use.endDate !== null).map(use => ({ from: use.startDate, to: use.endDate!, active: true, heldBeds: use.heldBeds })),
          cleaning: activity.cleaning, verificationReasons: activity.verificationReasons, maintenance: activity.maintenance ?? [],
        },
      };
    }),
    stays: stays.map(stay => ({
      stayId: stay.id, reservationId: stay.reservation_id, reservationReference: stay.reference,
      source: stay.source, mode: stay.mode, teamCategoryId: stay.category_id, teamCategoryNameSnapshot: stay.category_name_snapshot,
      roomId: stay.room_id, roomNumber: stay.number, exclusive: stay.exclusive, active: stay.active, status: stay.status,
      during: historicalInterval(stay.during, stay.empty_on), actualCheckInAt: stay.actual_check_in_at?.toISOString() ?? null,
      actualCheckOutAt: stay.actual_check_out_at?.toISOString() ?? null, capacityRetained: stay.capacity_retained, previousStayId: stay.previous_stay_id,
    })),
    occupants: occupants.map(occupant => ({
      id: occupant.id, stayId: occupant.room_stay_id, memberId: occupant.member_id, personId: occupant.person_id, bedId: occupant.bed_id,
      during: historicalInterval(occupant.during, occupant.empty_on), actualCheckInAt: occupant.actual_check_in_at?.toISOString() ?? null,
      actualCheckOutAt: occupant.actual_check_out_at?.toISOString() ?? null, active: occupant.active, releaseKind: occupant.release_kind,
      previousOccupantId: occupant.previous_occupant_id,
    })),
  };
}
