import {
  CardBatchResponseSchema, RoomOptionsResponseSchema,
  type CardBatch, type CardBatchQuery, type CreateCardBatch, type EditCardBatchRooms, type ReturnCards,
} from '@hms/contracts';
import { request } from '../api';
import type { useProtectedOperation } from '../reservations/operation';
import type { useCardRiskConfirmation } from '../stays/card-risk';
import { departureRooms, roomLabel, type LedgerRoom } from './form';

const batches = '/api/card-batches';

export function cardBatchListRequest(query: CardBatchQuery) {
  if (query.q) return { url: batches + '/search', body: query };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return `${batches}?${params}`;
}

export type LedgerWrite =
  | { kind: 'create'; input: CreateCardBatch }
  | { kind: 'return'; batch: CardBatch; input: ReturnCards }
  | { kind: 'rooms'; id: string; input: EditCardBatchRooms };

export function writeCardBatch(
  operation: ReturnType<typeof useProtectedOperation>, risk: ReturnType<typeof useCardRiskConfirmation>, write: LedgerWrite,
) {
  if (write.kind === 'create') return risk.run('WALK_IN', batches, write.input, CardBatchResponseSchema);
  if (write.kind === 'return') {
    const { batch, input } = write;
    const departureRoomLabels = input.confirmDeparture ? departureRooms(batch)
      .filter(room => !input.departureLinkIds || input.departureLinkIds.includes(room.linkId)).map(roomLabel) : [];
    return operation.run(`${batches}/${batch.id}/returns`, input, CardBatchResponseSchema, 'POST',
      { action: 'LEDGER', recipientName: batch.recipientName, departureRoomLabels });
  }
  const url = `${batches}/${write.id}/rooms`;
  if (write.input.action === 'add') return risk.run('WALK_IN', url, write.input, CardBatchResponseSchema, 'PATCH');
  return operation.run(url, write.input, CardBatchResponseSchema, 'PATCH');
}

export async function loadLedgerRooms(date: string, signal: AbortSignal): Promise<LedgerRoom[]> {
  const { rooms } = await request(`/api/room-options?date=${date}`, RoomOptionsResponseSchema, { signal });
  return rooms.sort((a, b) => roomLabel(a).localeCompare(roomLabel(b), 'zh-CN', { numeric: true }));
}
