import { describe, expect, it } from 'vitest';
import { shanghaiInputToInstant, instantToShanghaiInput, describeActualUse } from './time';

describe('M3 北京业务时间输入', () => {
  it('不借用浏览器本地时区，跨UTC日期也保持北京时间', () => {
    expect(shanghaiInputToInstant('2026-10-03T00:15')).toBe('2026-10-02T16:15:00.000Z');
    expect(instantToShanghaiInput('2026-10-02T16:15:00.000Z')).toBe('2026-10-03T00:15');
  });
  it('拒绝被JavaScript自动归一化的不存在日期和空输入', () => {
    expect(() => shanghaiInputToInstant('2026-02-30T12:00')).toThrow();
    expect(() => shanghaiInputToInstant('')).toThrow();
  });
  it('保留同日真实使用，不把零晚显示成未使用或一晚', () => {
    expect(describeActualUse('2026-10-03T01:00:00Z', '2026-10-03T02:00:00Z')).toBe('同日实际使用 · 0 晚');
    expect(describeActualUse('2026-10-02T15:00:00Z', '2026-10-02T17:00:00Z')).toBe('实际使用 1 晚');
    expect(describeActualUse('2026-10-03T01:00:00Z', null)).toBe('实际在住');
    expect(describeActualUse(null, null)).toBe('尚未登记实际入住');
  });
});
