import { expect, it } from 'vitest';
import { displayBeijingInstant } from '../src/core/time.js';
it('HK-03 native completion timestamp uses Beijing date across UTC midnight', () => {
  expect(displayBeijingInstant('2026-10-03T17:15:00Z')).toBe('2026-10-04 01:15（北京时间）');
  expect(displayBeijingInstant('2026-10-04T01:15:00+08:00')).toBe('2026-10-04 01:15（北京时间）');
  expect(displayBeijingInstant('invalid')).toBe('时间待核对');
});
