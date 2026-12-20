import { describe, it, expect } from 'vitest';
import { PrepareDeviceMoveSchema, RecoverDeviceMoveCardSchema, ReconcileDeviceMoveSchema } from './device-move.js';
const id='00000000-0000-4000-8000-000000000001';
const move={scope:'ROOM',expectedVersion:1,expectedStayVersion:1,targetRoomId:id,targetRoomVersion:1,targetStayId:id,allocationMode:'EXCLUSIVE',targetManualCards:[],occurrence:{kind:'NOW'},reason:'合成换房'};
describe('STAY-04 KEY-05 strict device move requests',()=>{
 it('only an immediate server-derived physical preparation is accepted',()=>{
  expect(PrepareDeviceMoveSchema.safeParse({deskId:id,amount:2,move}).success).toBe(true);
  for(const value of [{deskId:id,amount:101,move},{deskId:id,amount:1,lockCode:'forged',move},{deskId:id,amount:1,move:{...move,occurrence:{kind:'BACKFILL',occurredAt:'2026-10-01T00:00:00.000Z',reason:'合成补录'}}},{deskId:id,amount:1,move:{...move,devicePreparationId:id}}])expect(PrepareDeviceMoveSchema.safeParse(value).success).toBe(false);
 });
 it('consumed recovery requires the current target version and cannot accept alleged physical fields',()=>{
  const input={commandId:id,readCommandId:id,expectedTargetStayVersion:2,confirmedPhysicalReview:true,reason:'合成实际核对'};
  expect(RecoverDeviceMoveCardSchema.safeParse(input).success).toBe(true);
  for(const value of [{...input,expectedTargetStayVersion:undefined},{...input,expectedTargetStayVersion:0},{...input,chipSerial:'forged'},{...input,decision:'ALLOW_REISSUE'},{...input,confirmedPhysicalReview:false}])expect(RecoverDeviceMoveCardSchema.safeParse(value).success).toBe(false);
 });
 it('allowing another batch requires an explicit unverified count and never embeds another ISSUE payload',()=>{
  const input={commandId:id,readCommandId:id,decision:'ALLOW_REISSUE',acknowledgedUnverifiedCount:2,confirmedPhysicalReview:true,reason:'合成核对余量'};
  expect(ReconcileDeviceMoveSchema.safeParse(input).success).toBe(true);expect(ReconcileDeviceMoveSchema.safeParse({...input,acknowledgedUnverifiedCount:undefined}).success).toBe(false);expect(ReconcileDeviceMoveSchema.safeParse({...input,payload:{kind:'ISSUE'}}).success).toBe(false);
 });
});
