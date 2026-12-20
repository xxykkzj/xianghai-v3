import { randomUUID } from 'node:crypto';
/** Human-readable fixture fields are free text, not UUID identity fields.
 * Map all hex digits bijectively to letters so a valid random name cannot
 * accidentally contain a phone/document-shaped number after normalization.
 */
export function syntheticLabel(value: string = randomUUID()): string {
  return value.replaceAll('-', '').replace(/[0-9]/gu, digit => String.fromCharCode(103 + Number(digit)));
}
