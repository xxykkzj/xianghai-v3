import { describe, expect, it } from 'vitest';
import { redactSensitive } from '../src/privacy.js';
const id = '20fdf2fd-1067-48fc-bf72-b19663169562';
describe('DEV-06 OPS-01 operational device identifiers stay traceable', () => {
  it('preserves only the exact structured fields used by device and card audits', () => {
    const input = { preparationId: id, sourceStayId: id, sourceRoomId: id, targetStayId: id, targetRoomId: id, preparation_id: id, source_stay_id: id, source_room_id: id, target_stay_id: id, target_room_id: id, deskId: id, deviceId: id, pairingId: id, commandId: id, targetDeviceId: id, keyCardId: id, replacesCardId: id, intentId: id, sourceEventId: id, roomStayId: id, readCommandId: id, cardId: id,
      desk_id: id, device_id: id, pairing_id: id, command_id: id, target_device_id: id, key_card_id: id, replaces_card_id: id, intent_id: id, source_event_id: id, room_stay_id: id, read_command_id: id, card_id: id,
      buildingIds: [id], building_ids: [id], cardIds: [id], card_ids: [id], cancelledCommandIds: [id], cancelled_command_ids: [id] };
    expect(redactSensitive(input)).toEqual(input);
  });
  it('does not exempt free text, chip numbers, credentials, or malformed identifiers', () => {
    for (const input of [{ deskId: '19663169562' }, { deviceId: `prefix ${id}` }, { commandId: `${id} extra` },
      { chipSerial: id }, { clientSecret: id }, { pairingCode: '19663169562' }, { buildingIds: [id, { text: id }] }]) {
      const result = JSON.stringify(redactSensitive(input));
      if ('buildingIds' in input) expect(result).toContain('196****9562');
      else expect(result).not.toContain('19663169562');
    }
  });
});

describe('KEY-09 OPS-01 exact card-risk audit snapshot', () => {
  const digest = `abcdef${'a'.repeat(20)}19663169562${'b'.repeat(27)}`;
  it('retains only a strict hexadecimal digest in the snapshot field', () => {
    expect(digest).toHaveLength(64);
    expect(redactSensitive({ snapshot: digest })).toEqual({ snapshot: digest });
    for (const value of [digest.toUpperCase(), `x${digest}`, `${digest}x`, '19663169562']) {
      expect(redactSensitive({ snapshot: value })).not.toEqual({ snapshot: value });
    }
  });
  it('does not transfer the digest exception to free text, arrays or sensitive keys', () => {
    for (const value of [{ description: digest }, { snapshot: [digest] }, { secretSnapshot: digest }, { phoneSnapshot: digest }]) {
      expect(redactSensitive(value)).not.toEqual(value);
    }
  });
});
