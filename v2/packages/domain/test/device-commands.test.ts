import { describe, expect, it } from 'vitest';
import { DEVICE_OFFLINE_AFTER_MS, DEVICE_UNKNOWN_AFTER_MS, VENDOR_REQUEST_TIMEOUT_MS, deviceIsOnline, deviceCommandNeedsReconciliation, classifyIssueResult } from '../src/device-commands.js';

describe('DEV-04 / KEY-04/05 physical command outcomes', () => {
  const at = Date.parse('2026-10-04T04:00:00Z');
  it('heartbeat expiry cannot shorten the 300-second physical write allowance', () => {
    expect(DEVICE_OFFLINE_AFTER_MS).toBe(60_000);
    expect(VENDOR_REQUEST_TIMEOUT_MS).toBe(300_000);
    expect(DEVICE_UNKNOWN_AFTER_MS).toBeGreaterThan(VENDOR_REQUEST_TIMEOUT_MS);
    expect(deviceIsOnline(new Date(at - 60_000), new Date(at))).toBe(true);
    expect(deviceIsOnline(new Date(at - 60_001), new Date(at))).toBe(false);
    expect(deviceIsOnline(null, new Date(at))).toBe(false);
    expect(deviceCommandNeedsReconciliation('CLAIMED', new Date(at), new Date(at + 300_000))).toBe(false);
    expect(deviceCommandNeedsReconciliation('CLAIMED', new Date(at), new Date(at + DEVICE_UNKNOWN_AFTER_MS))).toBe(true);
    expect(deviceCommandNeedsReconciliation('SUCCEEDED', new Date(at), new Date(at + DEVICE_UNKNOWN_AFTER_MS))).toBe(false);
    expect(deviceCommandNeedsReconciliation('PENDING', null, new Date(at))).toBe(false);
  });
  it('retains each confirmed physical success when a later card in the batch fails', () => {
    expect(classifyIssueResult(3, ['000001', 'Ab0010'], 'NO_CARD')).toEqual({ state: 'FAILED', confirmedChipSerials: ['000001', 'Ab0010'], remainingCount: 1, needsReconciliation: false });
    expect(classifyIssueResult(3, ['000001', 'Ab0010', 'AB0010'], null)).toEqual({ state: 'SUCCEEDED', confirmedChipSerials: ['000001', 'Ab0010', 'AB0010'], remainingCount: 0, needsReconciliation: false });
    expect(classifyIssueResult(3, [], 'NO_CARD')).toEqual({ state: 'FAILED', confirmedChipSerials: [], remainingCount: 3, needsReconciliation: false });
  });
  it('never invents a full success for inconsistent counts or repeated chip identities', () => {
    expect(classifyIssueResult(3, ['000001'], null)).toEqual({ state: 'UNKNOWN', confirmedChipSerials: ['000001'], remainingCount: 2, needsReconciliation: true });
    expect(classifyIssueResult(2, ['000001', '000001'], 'DUPLICATE_CARD')).toEqual({ state: 'UNKNOWN', confirmedChipSerials: ['000001'], remainingCount: 1, needsReconciliation: true });
    expect(classifyIssueResult(1, ['000001', '000002'], null)).toEqual({ state: 'UNKNOWN', confirmedChipSerials: ['000001', '000002'], remainingCount: 0, needsReconciliation: true });
    expect(classifyIssueResult(1, ['000001'], 'VENDOR_ERROR')).toEqual({ state: 'FAILED', confirmedChipSerials: ['000001'], remainingCount: 0, needsReconciliation: false });
    expect(() => classifyIssueResult(0, [], null)).toThrow('DEVICE_AMOUNT_INVALID');
  });
});
