import {
  BuildingsResponseSchema, CardBatchResponseSchema, FloorRoomsResponseSchema, FloorsResponseSchema,
  type CardBatch, type CardBatchQuery, type CreateCardBatch, type EditCardBatchRooms, type ReturnCards,
} from '@hms/contracts';
import { request } from '../api';
import type { useProtectedOperation } from '../reservations/operation';
import type { useCardRiskConfirmation } from '../stays/card-risk';
import { departureRooms, roomLabel, type LedgerRoom } from './form';

const batches = '/api/card-batches';

export function cardBatchListUrl(query: CardBatchQuery): string {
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
  const { buildings } = await request('/api/buildings', BuildingsResponseSchema, { signal });
  const choices = await Promise.all(buildings.filter(building => !building.archived).map(async building => {
    const { floors } = await request(`/api/buildings/${building.id}/floors`, FloorsResponseSchema, { signal });
    return (await Promise.all(floors.filter(floor => !floor.archived).map(async floor => {
      const url = `/api/floors/${floor.id}/rooms?date=${date}`;
      const { rooms } = await request(url, FloorRoomsResponseSchema, { signal });
      return rooms.filter(room => room.kind === 'GUEST' && !room.archived)
        .map(room => ({
          roomId: room.id, roomNumber: room.number, buildingName: building.name,
          genderPolicy: room.effectiveGenderPolicy ?? 'ANY', state: room.state,
        }));
    }))).flat();
  }));
  return choices.flat().sort((a, b) => roomLabel(a).localeCompare(roomLabel(b), 'zh-CN', { numeric: true }));
}
