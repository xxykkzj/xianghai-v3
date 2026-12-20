/** Shared detection for human text; dedicated identity/contact fields do not use this rule. */
const separator = '[\\s\\p{Pd}]*';
const identity = `\\d(?:${separator}\\d){16}${separator}[\\dXx]`;
const mobile = `(?:\\+?86${separator})?1${separator}[3-9](?:${separator}\\d){9}`;
const personalPattern = () => new RegExp(`(?<!\\d)(?:${identity}|${mobile})(?!\\d)`, 'gu');
export type SensitivePersonalTextKind = 'identity' | 'mobile';

export function containsSensitivePersonalText(value: string): boolean {
  return personalPattern().test(value.normalize('NFKC'));
}

/** Map normalized matches back to the source, preserving unrelated spelling and typography. */
export function replaceSensitivePersonalText(value: string, replacement: (number: string, kind: SensitivePersonalTextKind) => string): string {
  let normalized = ''; let offset = 0;
  const spans: { start: number; end: number }[] = [];
  for (const char of value) {
    const part = char.normalize('NFKC');
    for (let index = 0; index < part.length; index++) spans.push({ start: offset, end: offset + char.length });
    normalized += part; offset += char.length;
  }
  let result = ''; let consumed = 0;
  for (const match of normalized.matchAll(personalPattern())) {
    const start = spans[match.index]!.start, end = spans[match.index + match[0].length - 1]!.end;
    const canonical = match[0].replace(/[\s\p{Pd}]/gu, '').toUpperCase();
    const kind = /^\d{17}[\dX]$/.test(canonical) ? 'identity' : 'mobile';
    const number = kind === 'mobile' ? canonical.replace(/^\+?86(?=1\d{10}$)/u, '') : canonical;
    result += value.slice(consumed, start) + replacement(number, kind); consumed = end;
  }
  return result + value.slice(consumed);
}
