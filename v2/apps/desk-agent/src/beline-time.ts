import { BridgeError } from './safety.js';
export const BELINE_TIME_ZONE = 'Asia/Shanghai' as const;
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BELINE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function text(date: Date): string {
  const fields = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
  return `${fields['year']}-${fields['month']}-${fields['day']} ${fields['hour']}:${fields['minute']}`;
}
/** Exact conversion, including a reverse check before any physical operation. */
export function belineMinute(instant: string): string {
  const value = Date.parse(instant);
  if (!Number.isFinite(value) || value % 60000 !== 0) throw new BridgeError('PROTOCOL_INVALID');
  const result = text(new Date(value));
  if (Date.parse(belineInstant(result)) !== value) throw new BridgeError('PROTOCOL_INVALID');
  return result;
}
/** Explicit modern China offset, checked against the named zone; unsupported historical offsets fail closed. */
export function belineInstant(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) throw new BridgeError('PROTOCOL_INVALID');
  const date = new Date(`${value.replace(' ', 'T')}:00+08:00`);
  if (!Number.isFinite(date.valueOf()) || text(date) !== value) throw new BridgeError('PROTOCOL_INVALID');
  // Reject a repeated local clock minute instead of selecting an occurrence implicitly.
  if (text(new Date(date.valueOf() - 3600000)) === value || text(new Date(date.valueOf() + 3600000)) === value) throw new BridgeError('PROTOCOL_INVALID');
  return date.toISOString();
}
