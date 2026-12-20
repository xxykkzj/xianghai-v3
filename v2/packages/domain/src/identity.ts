import { IdentityDocumentSchema, type IdentityDocument, type ProtectedDocument } from '@hms/contracts';
import { parseBusinessDate } from './business-date.js';
import { maskIdentityNumber } from './privacy.js';
export class IdentityValidationError extends Error {
  readonly code = 'IDENTITY_INVALID';
  constructor() { super('证件信息校验失败，请修改标出的字段，也可以先留空再补。'); }
}
/** Standard tables 1/2: https://zjw.beijing.gov.cn/Portals/0/zhuanti/fazhan/%E8%BA%AB%E4%BB%BD%E8%AF%81GB11643-1999.pdf
 * GB 11643-1999 MOD 11-2; format/checksum validation is not identity verification. */
export function normalizeIdentityDocument(document: IdentityDocument): IdentityDocument {
  const parsed = IdentityDocumentSchema.safeParse(document);
  if (!parsed.success) throw new IdentityValidationError();
  const number = parsed.data.number.trim().toUpperCase();
  if (parsed.data.type === 'CN_ID') {
    if (!/^\d{17}[0-9X]$/.test(number)) throw new IdentityValidationError();
    try { parseBusinessDate(`${number.slice(6,10)}-${number.slice(10,12)}-${number.slice(12,14)}`); } catch { throw new IdentityValidationError(); }
    const weights = [7,9,10,5,8,4,2,1,6,3,7,9,10,5,8,4,2];
    const sum = weights.reduce((total, weight, index) => total + Number(number[index]) * weight, 0);
    if ('10X98765432'[sum % 11] !== number[17]) throw new IdentityValidationError();
  } else if (!/^[A-Z0-9]{5,32}$/.test(number)) {
    // Other travel documents have several issuing formats: use bounded plain identifiers,
    // without pretending the mainland checksum applies or guessing an issuing authority.
    throw new IdentityValidationError();
  }
  return { type: parsed.data.type, number };
}
export function maskIdentityDocument(document: IdentityDocument | null): ProtectedDocument {
  return document === null ? { protected: false, type: null, masked: null } : { protected: true, type: document.type, masked: maskIdentityNumber(document.number) };
}
