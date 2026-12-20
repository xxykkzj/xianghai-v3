import { expect, it } from 'vitest';
import { checkBudgets, checkRace, summary } from './metrics.js';
it('performance keeps each end-to-end sample and fails the original strict 1000ms/500ms bounds', () => {
 expect(checkBudgets([50, 999.9], [499.9])).toEqual([]);
 expect(checkBudgets([5, 1000], [3, 500])).toEqual(['FLOOR_RENDER_OVER_BUDGET', 'ALLOCATION_HTTP_OVER_BUDGET']);
 expect(summary([1, 4, 10])).toEqual({ count: 3, minMs: 1, maxMs: 10, samplesMs: [1, 4, 10] });
});
it('performance refuses absent, invalid or selectively omitted metrics instead of treating them as fast', () => {
 for (const values of [[], [NaN], [Infinity], [-1]]) expect(() => summary(values)).toThrow('INVALID_METRICS');
 expect(() => checkBudgets([], [1])).toThrow('INVALID_METRICS');
});
it('performance requires ten distinct successful allocations or one winner and nine explicit conflicts', () => {
 expect(checkRace('DISTINCT', Array.from({ length: 10 }, () => 200))).toBe(true);
 expect(checkRace('SAME', [200, ...Array.from({ length: 9 }, () => 409)])).toBe(true);
 expect(checkRace('SAME', [200, 200, ...Array.from({ length: 8 }, () => 409)])).toBe(false);
 expect(checkRace('SAME', [200, ...Array.from({ length: 8 }, () => 409), 500])).toBe(false);
 expect(checkRace('DISTINCT', [200])).toBe(false);
});

it('requires the first complete floor opening to stay strictly below one second',()=>{expect(checkBudgets([10],[10],999.9)).toEqual([]);expect(checkBudgets([10],[10],1000)).toContain('FLOOR_OPEN_OVER_BUDGET');expect(checkBudgets([10],[10],1001)).toContain('FLOOR_OPEN_OVER_BUDGET');expect(()=>checkBudgets([10],[10],NaN)).toThrow('INVALID_METRICS');});
