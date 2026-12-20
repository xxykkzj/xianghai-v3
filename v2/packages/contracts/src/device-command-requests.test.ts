import { describe, expect, it } from 'vitest';
import { CreateDeviceCommandSchema, DeviceCommandOperationReceiptSchema, ReconcileDeviceCommandSchema } from './device-command-requests.js';
const id = '00000000-0000-4000-8000-000000000001';
describe('KEY-04 KEY-06 KEY-08 DEV-05 employee command contracts', () => {
 it('defaults one card and rejects client-supplied physical payload or entire-room checkout', () => {
  expect(CreateDeviceCommandSchema.parse({ kind: 'ISSUE', deskId: id, roomStayId: id, expectedStayVersion: 1 })).toMatchObject({ amount: 1 });
  for (const extra of [{ lockCode: 'other' }, { validUntil: '2099-01-01T00:00:00Z' }, { issueKind: 'NEW' }, { amount: 0 }, { amount: 101 }]) expect(CreateDeviceCommandSchema.safeParse({ kind: 'ISSUE', deskId: id, roomStayId: id, expectedStayVersion: 1, ...extra }).success).toBe(false);
  expect(CreateDeviceCommandSchema.safeParse({ kind: 'CHECKOUT', deskId: id, roomId: id }).success).toBe(false);
 });
 it('READ carries no target/credential and DISABLE requires the exact versioned card', () => {
  expect(CreateDeviceCommandSchema.parse({ kind: 'READ', deskId: id })).toEqual({ kind: 'READ', deskId: id });
  expect(CreateDeviceCommandSchema.safeParse({ kind: 'READ', deskId: id, clientSecret: 'x' }).success).toBe(false);
  expect(CreateDeviceCommandSchema.safeParse({ kind: 'DISABLE', deskId: id, chipSerial: 'x' }).success).toBe(false);
  expect(CreateDeviceCommandSchema.safeParse({ kind: 'DISABLE', deskId: id, keyCardId: id, expectedCardVersion: 1 }).success).toBe(true);
 });
 it('receipt rejects credentials and arbitrary persisted bodies', () => {
  expect(DeviceCommandOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 201, body: { clientSecret: 'x' } }).success).toBe(false);
  expect(DeviceCommandOperationReceiptSchema.parse({ state: 'NOT_FOUND' })).toEqual({ state: 'NOT_FOUND' });
 });
});

it('KEY-05 reconciliation requires a readback, explicit physical review and exact unverified count, never client-provided card facts',()=>{
 const base={readCommandId:id,expectedStayVersion:1,reason:'合成现场逐张核对',confirmedPhysicalReview:true};
 expect(ReconcileDeviceCommandSchema.safeParse({...base,decision:'REGISTER_CARD'}).success).toBe(true);
 expect(ReconcileDeviceCommandSchema.safeParse({...base,decision:'ALLOW_REISSUE'}).success).toBe(false);
 expect(ReconcileDeviceCommandSchema.safeParse({...base,decision:'ALLOW_REISSUE',acknowledgedUnverifiedCount:2}).success).toBe(true);
 for(const extra of [{confirmedPhysicalReview:false},{chipSerial:'forged'},{validUntil:'2099-01-01T00:00:00Z'}])expect(ReconcileDeviceCommandSchema.safeParse({...base,decision:'REGISTER_CARD',...extra}).success).toBe(false);
});
