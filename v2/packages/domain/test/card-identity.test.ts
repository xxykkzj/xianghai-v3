import { describe, expect, it } from 'vitest';
import { normalizeChipSerial, normalizePrintedCardNumber } from '../src/card-identity.js';
import { ManualCardRegistrationSchema, RecordManualCardsSchema } from '@hms/contracts';
describe('KEY-02 Q14 card identities remain distinct',()=>{
 it.each(['31','000031','NO.000031','no.31',' 31 '])('normalizes printed %s to its canonical number',input=>expect(normalizePrintedCardNumber(input)).toBe('NO.000031'));
 it.each(['','1234567','NO.0000031','31x','+31','３１','NO31','3 1'])('rejects malformed printed number %s',input=>expect(()=>normalizePrintedCardNumber(input)).toThrow());
 it('preserves chip case, leading zeros and punctuation exactly, never interpreting them as printed numbers',()=>{
  for(const chip of ['31','000031','NO.000031','no.000031','AB:09','ab:09'])expect(normalizeChipSerial(chip)).toBe(chip);
  for(const chip of ['', ' 31','31 ','31\n','31\u0000','x'.repeat(201)])expect(()=>normalizeChipSerial(chip)).toThrow('CARD_CHIP_IDENTITY_INVALID');
 });
 it('KEY-03 manual contract canonicalizes printed input and refuses legacy serial or fabricated chip IDs',()=>{
  const card={printedCardNumber:'31',validFrom:'2099-06-01T00:00:00Z',validUntil:'2099-06-04T04:00:00Z',issueKind:'COPY',confirmedPrepared:true,replacesCardId:null};
  expect(ManualCardRegistrationSchema.parse(card).printedCardNumber).toBe('NO.000031');
  expect(ManualCardRegistrationSchema.safeParse({...card,chipSerial:'31'}).success).toBe(false);
  const {printedCardNumber:ignored,...withoutPrinted}=card;void ignored;
  expect(ManualCardRegistrationSchema.safeParse({...withoutPrinted,serial:'31'}).success).toBe(false);
  expect(RecordManualCardsSchema.safeParse({expectedVersion:1,expectedStayVersion:1,occurrence:{kind:'NOW'},cards:[card,{...card,printedCardNumber:'NO.000031'}]}).success).toBe(false);
 });
});
