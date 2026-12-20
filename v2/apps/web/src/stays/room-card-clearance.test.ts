import { expect, it } from 'vitest';
import { roomCardClearanceIntent } from '@hms/contracts';
import { RequestFailure } from '../api';
import { roomLabel } from '../ledger/form';
import { roomCardsToClear } from './room-card-clearance';

const first = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';

it('按住宿段合计未收数，逐张卡拦截不会提示批次确认', () => {
  const rejected = (details: Record<string, unknown>) => new RequestFailure('rejected', 'CARD_RETURN_REQUIRED', '合成未收卡', undefined, 409, details);
  const room = { stayId: first, roomId: first, roomNumber: '101', buildingName: '合成东楼' };
  const rooms = roomCardsToClear(rejected({ batches: [
    { ...room, outstanding: 2 },
    { ...room, outstanding: 1 },
    { stayId: second, roomId: second, roomNumber: '101', buildingName: '合成西楼', outstanding: 4 },
  ] }));
  expect(rooms).toMatchObject([{ stayId: first, outstanding: 3 }, { stayId: second, outstanding: 4 }]);
  expect(rooms.map(roomLabel)).toEqual(['合成东楼/101', '合成西楼/101']);
  expect(roomCardsToClear(rejected({ cards: [{ stayId: first, roomId: first }] }))).toEqual([]);
});

it('原幂等请求保留办理范围和房间，只剥离显式确认', () => {
  const selections = [{ stayId: first, scope: 'ROOM' }, { stayId: second, scope: 'ROOM' }];
  const original = { expectedVersion: 1, selections };
  const retry = { ...original, selections: [{ ...selections[0], confirmRoomCardsCleared: true }, selections[1]] };
  expect(roomCardClearanceIntent(retry)).toEqual({ intent: original, confirmed: true });
  expect(roomCardClearanceIntent({ ...retry, expectedVersion: 2 }).intent).not.toEqual(original);
});
