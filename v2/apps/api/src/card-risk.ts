import { sql } from 'kysely';
import { CardRiskSnapshotSchema, type CardRiskAction, type CardRiskConfirmation, type CardRiskSnapshot } from '@hms/contracts';
import { businessDateAt, redactSensitiveText } from '@hms/domain';
import type { JsonValue } from '@hms/db';
import type { DateInterval, ReservationDatabase, ReservationChange } from './reservation-common.js';
import { ApiFailure } from './errors.js';
import { requestHash } from './security.js';

export interface CardRiskTarget { roomId: string; during: DateInterval; normalStayId?: string; actualFrom?: Date; ledgerCheckoutInProgress?: boolean }
// 结果未知即使已回报也不能放行，成功则要等业务落账。
export function blockingRoomCheckouts(db: ReservationDatabase, roomIds: readonly string[]) {
  return db.selectFrom('device_command').where('room_id', 'in', [...new Set(roomIds)])
    .where('kind', '=', 'CHECKOUT').where(eb => eb.or([
      eb('state', 'in', ['CLAIMED', 'UNKNOWN']),
      eb.and([eb('state', '=', 'SUCCEEDED'), eb('business_applied_at', 'is', null)]),
    ]));
}

export async function requireRoomDeviceFence(db: ReservationDatabase, roomIds: readonly string[]): Promise<void> {
  if (!roomIds.length) return;
  const commands = await blockingRoomCheckouts(db, roomIds).select(['id', 'room_id']).orderBy('id').execute();
  if (commands.length) throw new ApiFailure(409, 'ROOM_DEVICE_EXECUTION_BLOCKED', { roomIds: [...new Set(commands.map(c => c.room_id!))], commandIds: commands.map(c => c.id) });
}
export function cardRiskIntent<T extends object>(input: T): Omit<T, 'cardRiskConfirmation'> {
  const { cardRiskConfirmation: ignored, ...intent } = input as T & { cardRiskConfirmation?: unknown }; void ignored; return intent;
}
function endOfWindow(to: string, cutoff: string | null): Date {
  // With no configured checkout cutoff, cover the entire departure day rather than inventing noon.
  return cutoff ? new Date(`${to}T${cutoff.slice(0, 5)}:00+08:00`) : new Date(Date.parse(`${to}T00:00:00+08:00`) + 86400000);
}
/** Reads require caller-owned room locks for a commit; previews are advisory and are always revalidated. */
export async function buildCardRiskSnapshot(db: ReservationDatabase, action: CardRiskAction, intent: object, targets: readonly CardRiskTarget[]): Promise<CardRiskSnapshot | null> {
  const roomIds = [...new Set(targets.map(t => t.roomId))].sort(); if (!roomIds.length) return null;
  await requireRoomDeviceFence(db, targets.filter(t => !t.ledgerCheckoutInProgress).map(t => t.roomId));
  const now = (await sql<{ at: Date }>`select clock_timestamp() as at`.execute(db)).rows[0]!.at;
  const settings = await db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton', '=', true).executeTakeFirstOrThrow();
  const windows = targets.map(t => ({ ...t, from: t.actualFrom ?? new Date(`${t.during.from}T00:00:00+08:00`), until: endOfWindow(t.during.to, settings.card_expiry_local_time) }));
  const relevant = (roomId: string, from: Date, until: Date, normal?: { stayId: string; state: string; returnRequiredAt: Date | null }) =>
    until > now && windows.some(w => w.roomId === roomId && from < w.until && until > w.from
      && !(normal && w.normalStayId === normal.stayId && normal.state === 'ISSUED' && normal.returnRequiredAt === null));
  const [batches, cards, physical, commands, rooms, occupied] = await Promise.all([
    db.selectFrom('card_batch_room as l').innerJoin('card_batch as b', 'b.id', 'l.batch_id')
      .select(['l.room_id', 'l.stay_id', 'b.id', 'b.expires_on', 'b.card_count', 'b.returned_count', 'b.recipient_name'])
      .where('l.room_id', 'in', roomIds).where('l.removed_at', 'is', null)
      .where('b.source', '=', 'MANUAL')
      .whereRef('b.returned_count', '<', 'b.card_count').where('b.marked_disabled_in_lock', '=', false)
      .where('b.expires_on', '>=', businessDateAt(now)).orderBy('b.id').execute(),
    db.selectFrom('key_card').select(['id', 'version', 'room_id', 'room_stay_id', 'state', 'printed_card_number', 'chip_serial', 'return_required_at',
      sql<Date>`lower(valid)`.as('valid_from'), sql<Date>`upper(valid)`.as('valid_until')]).where('room_id', 'in', roomIds).where('state', 'in', ['ISSUED', 'LOST']).where(sql<Date>`upper(valid)`, '>', now).orderBy('id').execute(),
    db.selectFrom('device_command_card as p').innerJoin('device_command as c', 'c.id', 'p.command_id').select(['p.command_id', 'p.ordinal', 'p.chip_serial', 'p.binding_error', 'c.room_id',
      sql<Date>`lower(p.valid)`.as('valid_from'), sql<Date>`upper(p.valid)`.as('valid_until')]).where('c.room_id', 'in', roomIds).where('p.key_card_id', 'is', null).where('p.voided_at', 'is', null).where(sql<Date>`upper(p.valid)`, '>', now).orderBy('p.command_id').orderBy('p.ordinal').execute(),
    db.selectFrom('device_command').select(['id', 'room_id', 'state', 'payload']).where('room_id', 'in', roomIds).where('kind', '=', 'ISSUE').where('state', 'in', ['CLAIMED', 'UNKNOWN']).orderBy('id').execute(),
    db.selectFrom('room as r').innerJoin('building as b', 'b.id', 'r.building_id')
      .select(['r.id', 'r.number', 'b.name as buildingName']).where('r.id', 'in', roomIds).orderBy('r.id').execute(),
    db.selectFrom('room_stay as s').innerJoin('reservation as r', 'r.id', 's.reservation_id').select('s.room_id').where('s.room_id', 'in', roomIds)
      .where('s.actual_check_in_at', 'is not', null).where('s.actual_check_out_at', 'is', null)
      .where(eb => eb.or([eb('r.mode', '=', 'ROOM_BLOCK'), eb.exists(eb.selectFrom('room_stay_occupant as o').select('o.id').whereRef('o.room_stay_id', '=', 's.id').where('o.actual_check_in_at', 'is not', null).where('o.actual_check_out_at', 'is', null).where('o.release_kind', 'is', null))])).execute(),
  ]);
  const riskRooms: CardRiskSnapshot['rooms'] = [];
  for (const room of rooms) {
    const batchFacts = batches.filter(b => b.room_id === room.id && windows.some(w =>
      w.roomId === room.id && w.normalStayId !== b.stay_id && businessDateAt(w.from) <= b.expires_on))
      .map(b => ({ batchId: b.id, stayId: b.stay_id, outstanding: b.card_count - b.returned_count, expiresOn: b.expires_on,
        recipientName: redactSensitiveText(b.recipient_name) }));
    const cardFacts = cards.filter(c => relevant(room.id, c.valid_from, c.valid_until, { stayId: c.room_stay_id, state: c.state, returnRequiredAt: c.return_required_at }) && c.room_id === room.id)
      .map(c => ({ id: c.id, version: c.version, stayId: c.room_stay_id, state: c.state as 'ISSUED' | 'LOST', printedCardNumber: c.printed_card_number, chipSerial: c.chip_serial, validFrom: c.valid_from.toISOString(), validUntil: c.valid_until.toISOString(), returnRequiredAt: c.return_required_at?.toISOString() ?? null }));
    const unboundCards = physical.filter(p => p.room_id === room.id && relevant(room.id, p.valid_from, p.valid_until)).map(p => ({ commandId: p.command_id, ordinal: p.ordinal, chipSerial: p.chip_serial, validFrom: p.valid_from.toISOString(), validUntil: p.valid_until.toISOString(), bindingError: p.binding_error }));
    const commandFacts: CardRiskSnapshot['rooms'][number]['commands'] = [];
    for (const command of commands.filter(c => c.room_id === room.id)) {
      const payload = command.payload && typeof command.payload === 'object' && !Array.isArray(command.payload) ? command.payload : {};
      const from = typeof payload['validFrom'] === 'string' ? new Date(payload['validFrom']) : new Date(NaN), until = typeof payload['validUntil'] === 'string' ? new Date(payload['validUntil']) : new Date(NaN);
      const valid = Number.isFinite(from.valueOf()) && Number.isFinite(until.valueOf()) && from < until;
      if (!valid || relevant(room.id, from, until)) commandFacts.push({ id: command.id, kind: 'ISSUE', state: command.state as 'CLAIMED' | 'UNKNOWN', validFrom: valid ? from.toISOString() : null, validUntil: valid ? until.toISOString() : null });
    }
    if (!batchFacts.length && !cardFacts.length && !unboundCards.length && !commandFacts.length) continue;
    const inUse = occupied.some(o => o.room_id === room.id);
    riskRooms.push({ roomId: room.id, roomNumber: redactSensitiveText(room.number), buildingName: redactSensitiveText(room.buildingName), cards: cardFacts, ...(batchFacts.length ? { batches: batchFacts } : {}), unboundCards, commands: commandFacts, occupied: inUse,
      remedy: inUse ? '同房还有人在住，请先核对并收回或逐张注销旧卡；此时不能在必达软件里办理整房退房。' : '请先核对并收回或逐张注销旧卡；确认房间无人后，可在必达软件里对这间房办理退房，使未收回的卡失效。' });
  }
  if (!riskRooms.length) return null;
  // NOW uses the business day, not a changing millisecond timestamp. The actual instant still filters risk above.
  const targetFacts = targets.map(t => ({ roomId: t.roomId, during: t.during, normalStayId: t.normalStayId ?? null }));
  const snapshot = requestHash({ version: 1, action, intent: cardRiskIntent(intent), businessDate: businessDateAt(now), cutoff: settings.card_expiry_local_time, targets: targetFacts, rooms: riskRooms });
  return CardRiskSnapshotSchema.parse({ snapshot, action, rooms: riskRooms });
}
export async function requireCardRiskConfirmation(db: ReservationDatabase, action: CardRiskAction, intent: object, targets: readonly CardRiskTarget[], confirmation?: CardRiskConfirmation): Promise<JsonValue> {
  const risk = await buildCardRiskSnapshot(db, action, intent, targets);
  return confirmCardRiskSnapshot(risk, confirmation);
}
export function withCardRiskAudit(change: ReservationChange, proof: JsonValue): ReservationChange {
  return proof === null ? change : { ...change, audit: { ...(change.audit as Record<string, JsonValue>), cardRiskConfirmation: proof } };
}
export function confirmCardRiskSnapshot(risk: CardRiskSnapshot | null, confirmation?: CardRiskConfirmation): JsonValue {
  if (!risk) return null;
  if (!confirmation?.confirmed) throw new ApiFailure(409, 'CARD_RISK_CONFIRMATION_REQUIRED', { cardRisk: risk });
  if (confirmation.snapshot !== risk.snapshot) throw new ApiFailure(409, 'CARD_RISK_CONFIRMATION_STALE', { cardRisk: risk });
  return { snapshot: risk.snapshot, action: risk.action, rooms: risk.rooms.map(room => ({ roomId: room.roomId, occupied: room.occupied,
    ...(room.batches ? { batches: room.batches.map(b => ({ batchId: b.batchId, stayId: b.stayId, outstanding: b.outstanding, expiresOn: b.expiresOn })) } : {}),
    cards: room.cards.map(c => ({ id: c.id, version: c.version, stayId: c.stayId, state: c.state, validFrom: c.validFrom, validUntil: c.validUntil, returnRequiredAt: c.returnRequiredAt })),
    unboundCards: room.unboundCards.map(c => ({ commandId: c.commandId, ordinal: c.ordinal, validFrom: c.validFrom, validUntil: c.validUntil, bindingError: c.bindingError })), commands: room.commands })) };
}
