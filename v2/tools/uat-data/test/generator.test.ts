import { describe, expect, it } from 'vitest';
import { generateDataset } from '../src/index.js';

describe('OPS-05 synthetic modes', () => {
  it('empty mode has no staff records', () => { expect(generateDataset('empty').staff).toEqual([]); });
  it.each(['scenario', 'team'] as const)('%s mode clearly labels synthetic identities and deferred fixtures', (mode) => {
    const dataset = generateDataset(mode);
    expect(dataset.mode).toBe(mode);
    expect(dataset.staff).toHaveLength(4);
    expect(dataset.staff.every((staff) => staff.name.startsWith('合成'))).toBe(true);
    expect(dataset.deferredMilestones).not.toContain('M1');
    expect(dataset.deferredMilestones).toContain('M4');
  });
  it('produces deterministic data without guest identity or phone values', () => {
    expect(generateDataset('scenario')).toEqual(generateDataset('scenario'));
    expect(JSON.stringify(generateDataset('scenario'), (key, value: unknown) => key === 'digest' ? undefined : value)).not.toMatch(/1[3-9]\d{9}|\d{17}[0-9X]/u);
  });
});


it('INV-01 INV-02 OPS-05 builds 48 guest rooms and 108 physical beds, with UTILITY outside capacity', () => {
  const inventory = generateDataset('scenario').inventory;
  expect(inventory.buildings).toHaveLength(3);
  expect(inventory.floors).toHaveLength(6);
  expect(inventory.rooms.filter((room) => room.kind === 'GUEST')).toHaveLength(48);
  expect(inventory.rooms.filter((room) => room.kind === 'UTILITY')).toHaveLength(3);
  expect(inventory.beds).toHaveLength(108);
  const guestIds = new Set(inventory.rooms.filter((room) => room.kind === 'GUEST').map((room) => room.id));
  expect(inventory.beds.every((bed) => guestIds.has(bed.room_id))).toBe(true);
  expect(inventory.rooms.every((room) => !('status' in room) && !('capacity' in room))).toBe(true);
  expect(generateDataset('empty').inventory.rooms).toEqual([]);
});
