import { randomBytes, randomUUID } from 'node:crypto';
import { expect,it } from 'vitest';
import { createUatIssuer,windowBudget } from './issuer.js';
it('HK-02 IAM-03 C3 simulator code is one-use, expires and keeps installation identity stable',async()=>{
 let clock=1000;const key=randomBytes(32).toString('hex'),issuer=createUatIssuer(key,()=>clock),installationId=randomUUID();
 const first=await issuer.issue(key,{installationId});expect(await issuer.exchange(first.code)).toMatchObject({openid:`synthetic-uat-${installationId}`});await expect(issuer.exchange(first.code)).rejects.toThrow();
 const next=await issuer.issue(key,{installationId});clock+=300001;await expect(issuer.exchange(next.code)).rejects.toThrow();const last=await issuer.issue(key,{installationId});expect(await issuer.exchange(last.code)).toMatchObject({openid:`synthetic-uat-${installationId}`});
});
it('HK-02 IAM-05 C3 memory issuance and gateway request budgets are fixed and bounded',async()=>{
 let clock=0;const key=randomBytes(32).toString('hex'),issuer=createUatIssuer(key,()=>clock);
 for(let window=0;window<4;window++){for(let i=0;i<30;i++)await issuer.issue(key,{installationId:randomUUID()});await expect(issuer.issue(key,{installationId:randomUUID()})).rejects.toMatchObject({status:429});clock+=60000;}
 for(let i=0;i<8;i++)await issuer.issue(key,{installationId:randomUUID()});await expect(issuer.issue(key,{installationId:randomUUID()})).rejects.toMatchObject({status:429});clock=300001;await expect(issuer.issue(key,{installationId:randomUUID()})).resolves.toHaveProperty('code');
 const budget=windowBudget(2,()=>clock);expect([budget(),budget(),budget()]).toEqual([true,true,false]);clock+=60000;expect(budget()).toBe(true);
});
