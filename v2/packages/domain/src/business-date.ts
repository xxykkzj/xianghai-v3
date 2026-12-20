declare const businessDateBrand: unique symbol;
export type BusinessDate = string & { readonly [businessDateBrand]: true };
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a calendar date without involving the host timezone or Date coercion. */
export function parseBusinessDate(value: string): BusinessDate {
  const match = datePattern.exec(value);
  if (!match) throw new Error('业务日期必须使用 YYYY-MM-DD 格式。');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > (daysInMonth[month - 1] ?? 0)) {
    throw new Error('业务日期不是有效的日历日期。');
  }
  return value as BusinessDate;
}

/** Beijing has used UTC+08:00 for every date this application supports. */
export function businessDateAt(instant: Date | string): BusinessDate {
  let timestamp: number;
  if (typeof instant === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(instant);
    if (!match || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) {
      throw new Error('时间必须包含明确的时区和有效时刻。');
    }
    parseBusinessDate(match[1] ?? '');
    const offset = match[5] ?? '';
    if (offset !== 'Z' && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) {
      throw new Error('时间的时区偏移无效。');
    }
    timestamp = Date.parse(instant);
  } else {
    timestamp = instant.getTime();
  }
  if (!Number.isFinite(timestamp)) throw new Error('无法确定有效的业务时间。');
  const beijing = new Date(timestamp + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(beijing.getTime())) throw new Error('业务时间超出支持范围。');
  return parseBusinessDate(beijing.toISOString().slice(0, 10));
}
