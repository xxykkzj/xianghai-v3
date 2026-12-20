import { describe, expect, it } from 'vitest';
import { containsSensitivePersonalText, replaceSensitivePersonalText } from '../src/privacy-text.js';

describe('M1-R3 shared text-number scanner', () => {
  it('normalizes country prefix, full-width digits and separators only inside the replaced span', () => {
    const input = 'ﬀＡ①房 +８６－１３８ ００００\t００００ 和 ００００００ ２００００１０１ ０００ｘ 👤';
    const seen: string[] = [];
    expect(containsSensitivePersonalText(input)).toBe(true);
    expect(replaceSensitivePersonalText(input, (value, kind) => { seen.push(`${kind}:${value}`); return '[hidden]'; })).toBe('ﬀＡ①房 [hidden] 和 [hidden] 👤');
    expect(seen).toEqual(['mobile:13800000000', 'identity:00000020000101000X']);
  });
  it('does not invent a phone from digits separated by words or from masked fragments', () => {
    for (const value of ['138****0000', '138合成00000000', 'Ａ-301/302', '2026-10-04 12:30', '012345678901234567890']) {
      expect(containsSensitivePersonalText(value)).toBe(false);
      expect(replaceSensitivePersonalText(value, () => 'hidden')).toBe(value);
    }
  });
  it('keeps independent matches and callback boundaries even after compatibility expansion and emoji', () => {
    const input = '🛏 ﬃ 138-0000-0000 / 000000-20000101-000X';
    expect(replaceSensitivePersonalText(input, (value, kind) => kind === 'identity' ? 'ID' : 'TEL')).toBe('🛏 ﬃ TEL / ID');
  });
});
