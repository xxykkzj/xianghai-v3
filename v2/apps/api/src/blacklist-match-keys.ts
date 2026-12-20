import { sql, type RawBuilder } from 'kysely';
// Explicit Unicode White_Space plus BOM, so matching does not depend on database LC_CTYPE.
const whitespace = '\u0009\u000a\u000b\u000c\u000d\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
export function blacklistNameKey(value: RawBuilder<string | null>) {
 return sql<string | null>`nullif(translate(normalize(${value}, NFKC), ${whitespace}, ''), '')`;
}
export function blacklistPhoneKey(value: RawBuilder<string | null>) {
 const compact = sql<string | null>`translate(normalize(${value}, NFKC), ${whitespace}, '')`;
 const digits = sql<string | null>`regexp_replace(${compact}, '[^0-9]', '', 'g')`;
 // Strip 86/0086 only for a complete mainland mobile number. Foreign numbers and extensions retain their digits.
 return sql<string | null>`case when ${compact} ~ ${String.raw`^\+?[0-9()-]+$`} then nullif(regexp_replace(${digits}, '^(0086|86)(1[3-9][0-9]{9})$', ${String.raw`\2`}), '') else null end`;
}
