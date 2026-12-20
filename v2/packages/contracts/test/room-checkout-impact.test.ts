import { describe, expect, it } from 'vitest';
import { ConfirmRoomCheckoutSchema, DispatchRoomCheckoutSchema, RoomCheckoutDeskSelectionSchema, RoomCheckoutImpactSchema } from '../src/room-checkout.js';
const id='ab000000-0000-4000-8000-000000000001',snapshot='a'.repeat(64);
describe('KEY-09 M8-R1 explicit whole-room impact confirmation',()=>{
 it('requires strict affirmative snapshot confirmation and refuses client-supplied exclusions',()=>{
  const base={roomId:id,deskId:id},impactConfirmation={snapshot,confirmed:true};
  expect(RoomCheckoutDeskSelectionSchema.safeParse({...base,impactConfirmation}).success).toBe(true);
  for(const value of [{snapshot,confirmed:false},{snapshot:'x',confirmed:true},{snapshot,confirmed:true,departingStayIds:[id]}])expect(RoomCheckoutDeskSelectionSchema.safeParse({...base,impactConfirmation:value}).success).toBe(false);
  expect(RoomCheckoutDeskSelectionSchema.safeParse({...base,departingStayIds:[id]}).success).toBe(false);
 });
 it('allows omission for server-evaluated zero impact, while dispatch and manual carry the same typed confirmation',()=>{
  expect(DispatchRoomCheckoutSchema.safeParse({expectedVersion:1,deskId:id}).success).toBe(true);
  expect(DispatchRoomCheckoutSchema.safeParse({expectedVersion:1,deskId:id,impactConfirmation:{snapshot,confirmed:true}}).success).toBe(true);
  expect(ConfirmRoomCheckoutSchema.safeParse({snapshot,confirmedPerformed:true,reason:'合成线下已核对',impactConfirmation:{snapshot,confirmed:true}}).success).toBe(true);
  expect(ConfirmRoomCheckoutSchema.safeParse({snapshot,confirmedPerformed:false,reason:'合成线下已核对',impactConfirmation:{snapshot,confirmed:true}}).success).toBe(false);
 });
 it('exposes only bounded-shape impact metadata with integer counts',()=>{
  const impact={snapshot,otherStayCardCount:2,unboundCardCount:1};expect(RoomCheckoutImpactSchema.safeParse(impact).success).toBe(true);
  for(const value of [{...impact,otherStayCardCount:-1},{...impact,unboundCardCount:0.5},{...impact,guestName:'合成住客'}])expect(RoomCheckoutImpactSchema.safeParse(value).success).toBe(false);
 });
});
