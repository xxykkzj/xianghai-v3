import { describe, expect, it } from 'vitest';
import { AllocationPlanSchema, CreateReservationSchema, DraftResponseSchema, SaveReservationDraftSchema, ProtectedDocumentSchema } from '../src/reservations.js';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const member = (n: number) => ({ id: id(n), personId: null, name: `合成访客${n}`, gender: 'MALE', phone: null, document: { action: 'CLEAR' } });
const payload = { source: 'FRONT_DESK', mode: 'PERSON', during: { from: '2026-10-03', to: '2026-10-05' }, contact: null, referrer: null, remarks: '', members: [member(1)] };
describe('M2 reservation contracts', () => {
  it('[RES-07][IDC-04] accepts 500 protected draft members and version zero, but rejects photos and excess rows', () => {
    expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, members: Array.from({ length: 500 }, (_, i) => member(i + 1)) } }).success).toBe(true);
    expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, members: Array.from({ length: 501 }, (_, i) => member(i + 1)) } }).success).toBe(false);
    expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, photo: 'data:image/png;base64,not-allowed' } }).success).toBe(false);
  });
  it('[IDC-04][RES-06] create only accepts a safe draft reference; a draft response cannot contain raw document fields', () => {
    expect(CreateReservationSchema.safeParse({ draftId: id(1), draftVersion: 1 }).success).toBe(true);
    expect(CreateReservationSchema.safeParse({ draftId: id(1), draftVersion: 1, documentNumber: 'raw' }).success).toBe(false);
    expect(DraftResponseSchema.safeParse({ draft: { id: id(1), version: 1, reservationId: null, payload: { ...payload, members: [{ ...member(1), document: { type: 'PASSPORT', masked: '[已隐藏]', protected: true, number: 'SYNTHETIC' } }] } } }).success).toBe(false);
  });
  it('[ALLOC-03][INV-C][INV-D] ROOM_BLOCK is exclusive with declared gender and no false occupant assignment', () => {
    const row = { clientId: id(1), mode: 'ROOM_BLOCK', roomId: id(2), roomVersion: 1, during: payload.during, allocationMode: 'EXCLUSIVE', gender: 'MALE' };
    expect(AllocationPlanSchema.safeParse({ expectedVersion: 1, placements: [row] }).success).toBe(true);
    for (const changed of [{ ...row, memberIds: [id(3)] }, { ...row, allocationMode: 'SHARED' }, { ...row, gender: 'ANY' }, { ...row, during: { from: '2026-10-05', to: '2026-10-05' } }]) {
      expect(AllocationPlanSchema.safeParse({ expectedVersion: 1, placements: [changed] }).success).toBe(false);
    }
  });
  it('[ALLOC-05] rejects repeated row and member identities instead of losing or duplicating members', () => {
    const row = { clientId: id(1), mode: 'PERSON', roomId: id(2), roomVersion: 1, during: payload.during, allocationMode: 'SHARED', memberIds: [id(3), id(3)] };
    expect(AllocationPlanSchema.safeParse({ expectedVersion: 1, placements: [row] }).success).toBe(false);
    expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, members: [member(1), member(1)] } }).success).toBe(false);
  });
});

it('[IDC-04][OPS-04] free text rejects misplaced document numbers while dedicated document input accepts them', () => {
  const syntheticNumber = `${'9'.repeat(17)}X`;
  expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, remarks: syntheticNumber } }).success).toBe(false);
  expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, members: [{ ...member(1), name: syntheticNumber }] } }).success).toBe(false);
  expect(SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, members: [{ ...member(1), document: { action: 'SET', type: 'CN_ID', number: syntheticNumber } }] } }).success).toBe(true);
});


it('[IDC-04][OPS-04] phones accept telephone punctuation but cannot be used as plaintext document storage', () => {
  const parsePhone = (phone: string) => SaveReservationDraftSchema.safeParse({ expectedVersion: 0, payload: { ...payload, contact: { name: '合成联系人', phone }, members: [{ ...member(1), phone }] } }).success;
  for (const phone of ['+86 199 0000 0000', '(010) 0000-0000', '+61 400 000 000', '']) expect(parsePhone(phone)).toBe(true);
  for (const phone of ['9'.repeat(18), '9'.repeat(17) + 'X', '999999 20000101 0011', 'PASSPORT0001', '＋８６１９９００００００００']) expect(parsePhone(phone)).toBe(false);
});
it('[IDC-04] protected document view enforces an actual mask rather than trusting a property name', () => {
  const view = (type: string, masked: string) => ProtectedDocumentSchema.safeParse({ protected: true, type, masked }).success;
  expect(view('CN_ID', '999999********0011')).toBe(true);
  expect(view('PASSPORT', 'TESTPA***0001')).toBe(true);
  expect(view('TAIWAN_PERMIT', '[已隐藏]')).toBe(true);
  for (const masked of ['9'.repeat(18), 'TESTP0000001', '999999*0011']) expect(view('CN_ID', masked)).toBe(false);
  expect(view('PASSPORT', 'TESTP0000001')).toBe(false);
});
