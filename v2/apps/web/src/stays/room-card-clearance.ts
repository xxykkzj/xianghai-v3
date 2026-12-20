import { RoomCardClearanceDetailsSchema } from '@hms/contracts';
import type { RequestFailure } from '../api';

export function roomCardsToClear(failure: RequestFailure | null | undefined) {
  if (failure?.code !== 'CARD_RETURN_REQUIRED' || failure.kind !== 'rejected') return [];
  const details = RoomCardClearanceDetailsSchema.safeParse(failure.details);
  const rooms = new Map<string, { stayId: string; roomNumber: string; outstanding: number }>();
  for (const batch of details.data?.batches ?? []) {
    const room = rooms.get(batch.stayId);
    if (room) room.outstanding += batch.outstanding;
    else rooms.set(batch.stayId, { ...batch });
  }
  return [...rooms.values()];
}
