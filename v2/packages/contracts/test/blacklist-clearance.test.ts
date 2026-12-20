import { BlacklistOperationReceiptSchema } from '../src/blacklists.js';
import { describe, expect, it } from 'vitest';
import { BlacklistClearanceSchema, BlacklistMatchSchema } from '../src/reservations.js';
const id='77777777-7777-4777-8777-777777777777';
describe('IDC-03 IDC-04 explicit current blacklist clearance',()=>{
 it('rejects an old ID-only or absent matching snapshot',()=>{
  expect(BlacklistClearanceSchema.safeParse({expectedVersion:1,reason:'合成逐人核对'}).success).toBe(false);
 });
 it('requires and preserves entry version and kind plus current person version',()=>{
  const value={expectedVersion:1,expectedPersonVersion:2,expectedMatches:[{id,version:3,kind:'POSSIBLE'}],reason:'合成逐人核对'};
  expect(BlacklistClearanceSchema.safeParse(value).success).toBe(true);
  expect(BlacklistMatchSchema.safeParse({id,version:3,kind:'POSSIBLE',reason:'合成原因'}).success).toBe(true);
 });
 it('rejects duplicate matches and empty explanations',()=>{
  const match={id,version:3,kind:'EXACT'};
  expect(BlacklistClearanceSchema.safeParse({expectedVersion:1,expectedPersonVersion:2,expectedMatches:[match,match],reason:'合成核对'}).success).toBe(false);
  expect(BlacklistClearanceSchema.safeParse({expectedVersion:1,expectedPersonVersion:2,expectedMatches:[match],reason:' '}).success).toBe(false);
 });
 it('accepts minimal blacklist receipts and rejects personal data embedded in successful receipt bodies',()=>{expect(BlacklistOperationReceiptSchema.safeParse({state:'COMPLETED',status:201,body:{entry:{id,version:1}}}).success).toBe(true);expect(BlacklistOperationReceiptSchema.safeParse({state:'COMPLETED',status:200,body:{batch:{id,version:1,state:'PREVIEW'}}}).success).toBe(true);expect(BlacklistOperationReceiptSchema.safeParse({state:'COMPLETED',status:201,body:{entry:{id,version:1,name:'合成不可放回执',document:{number:'SYN000001'}}}}).success).toBe(false);});

});
