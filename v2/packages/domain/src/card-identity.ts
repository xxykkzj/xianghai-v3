import { PrintedCardNumberSchema } from '@hms/contracts';
/** Card-face numbers alone have a known numeric format. Never apply this to historic serials. */
export function normalizePrintedCardNumber(input:string):string { return PrintedCardNumberSchema.parse(input); }
/** Preserve vendor chip IDs exactly: no trimming, case folding, numeric conversion or zero removal. */
export function normalizeChipSerial(input:string):string {
 if(typeof input!=='string'||input.length<1||input.length>200||input.trim()!==input||/[\u0000-\u001f\u007f-\u009f]/u.test(input))throw new Error('CARD_CHIP_IDENTITY_INVALID');
 return input;
}
