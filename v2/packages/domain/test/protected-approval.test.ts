import { describe, expect, it } from 'vitest';
import { createProtectedApprovalVault } from '../src/server/protected-approval-vault.js';
const context={scopeId:'synthetic',inboxId:'inbox-1',revisionId:'revision-1',kind:'RAW' as const};
const config={activeKeyVersion:'v1',encryptionKeys:{v1:new Uint8Array(32).fill(11)},fingerprintKey:new Uint8Array(32).fill(12)};
describe('M6 protected approval revisions',()=>{
 it('[APR-04][IDC-04] protects invalid original values on first write with unique nonce and stable keyed fingerprints',()=>{
  const vault=createProtectedApprovalVault(config); const raw={badDocument:'SYNTHETIC-INVALID',missingDate:null};
  const a=vault.encrypt(raw,context);const b=vault.encrypt(raw,context);
  expect(a.nonce).not.toBe(b.nonce);expect(JSON.stringify(a)).not.toContain(raw.badDocument);expect(vault.decrypt(a,context)).toEqual(raw);
  expect(vault.fingerprint({a:1,b:2})).toBe(vault.fingerprint({b:2,a:1}));
  expect(vault.fingerprint(raw)).not.toBe(createProtectedApprovalVault({...config,fingerprintKey:new Uint8Array(32).fill(13)}).fingerprint(raw));
 });
 it('[APR-04][IDC-04] authenticates kind, revision, inbox and scope and rejects reused keys or oversized UTF8',()=>{
  const vault=createProtectedApprovalVault(config);const envelope=vault.encrypt({name:'合成'},context);
  for(const changed of [{...context,kind:'CORRECTION' as const},{...context,revisionId:'other'},{...context,inboxId:'other'},{...context,scopeId:'other'}]) expect(()=>vault.decrypt(envelope,changed)).toThrow();
  expect(()=>createProtectedApprovalVault({...config,fingerprintKey:config.encryptionKeys.v1})).toThrow();
  expect(()=>vault.encrypt({x:'汉'.repeat(700000)},context)).toThrow();
 });
});
it('[APR-04][IDC-04] supports old key versions and long external scopes without weakening context binding',()=>{
 const old=createProtectedApprovalVault(config);const longContext={...context,scopeId:'s'.repeat(200)};const envelope=old.encrypt({synthetic:true},longContext);
 const rotated=createProtectedApprovalVault({...config,activeKeyVersion:'v2',encryptionKeys:{...config.encryptionKeys,v2:new Uint8Array(32).fill(14)}});
 expect(rotated.decrypt(envelope,longContext)).toEqual({synthetic:true});expect(rotated.encrypt({},longContext).keyVersion).toBe('v2');
 expect(()=>rotated.decrypt({...envelope,tag:'a'.repeat(22)},longContext)).toThrow();
 expect(()=>old.encrypt({}, {...context,scopeId:'s'.repeat(201)})).toThrow();
 expect(()=>old.fingerprint({unsafe:undefined})).toThrow();
});
