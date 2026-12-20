import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { TABLE_ALGORITHM, createKeyConfirmations, parseBackupManifest, verifyKeyConfirmations, type CurrentManifest } from '../src/backup-manifest.js';
import { integrationPersonalDataConfig } from '../../../apps/api/src/integration/personal-data-test-config.js';
const config=integrationPersonalDataConfig();
function manifest():CurrentManifest{const id=randomUUID();return {version:2,id,createdAt:new Date().toISOString(),sourcePurpose:'test',sourceMarkerHash:'1'.repeat(64),archiveSha:'2'.repeat(64),nonce:Buffer.alloc(12,1).toString('base64url'),tag:Buffer.alloc(16,2).toString('base64url'),tables:[{schema:'public',table:'empty',count:0,algorithm:TABLE_ALGORITHM,digest:'3'.repeat(64)}],...createKeyConfirmations(id,config,[config.activeKeyVersion],[config.activeKeyVersion])};}
describe('OPS-03 strict bounded v2 backup manifests and independent key confirmation',()=>{
 it('accepts an empty table, fixed-length proofs and no business samples',()=>{const value=manifest();expect(parseBackupManifest(value,value.id)).toEqual(value);expect(()=>verifyKeyConfirmations(value,config)).not.toThrow();expect(JSON.stringify(value)).not.toContain('ciphertext');});
 it.each([
  ['unknown version',(m:CurrentManifest)=>({...m,version:3})],
  ['extra top-level field',(m:CurrentManifest)=>({...m,rows:[]})],
  ['unknown algorithm',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],algorithm:'XOR'}]})],
  ['extra table field',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],rows:[]}]})],
  ['negative count',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],count:-1}]})],
  ['fractional count',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],count:1.1}]})],
  ['unsafe count',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],count:Number.MAX_SAFE_INTEGER+1}]})],
  ['uppercase digest',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],digest:'A'.repeat(64)}]})],
  ['short digest',(m:CurrentManifest)=>({...m,tables:[{...m.tables[0],digest:'a'.repeat(63)}]})],
  ['duplicate table',(m:CurrentManifest)=>({...m,tables:[m.tables[0],m.tables[0]]})],
  ['unknown key family',(m:CurrentManifest)=>({...m,keyConfirmations:[{...m.keyConfirmations[0],family:'anything'}]})],
  ['duplicate key proof',(m:CurrentManifest)=>({...m,keyConfirmations:[...m.keyConfirmations,m.keyConfirmations[0]]})],
  ['missing independent HMAC proof',(m:CurrentManifest)=>({...m,keyConfirmations:m.keyConfirmations.filter(p=>p.family!=='personal-hmac')})],
  ['noncanonical challenge',(m:CurrentManifest)=>({...m,keyChallenge:m.keyChallenge+'='})],
 ] as const)('rejects %s',(label,change)=>{const value=manifest();expect(()=>parseBackupManifest(change(value),value.id),label).toThrow();});
 it.each(['identity-encryption','protected-payload-encryption','personal-hmac'] as const)('rejects same-version wrong %s key',family=>{const value=manifest(),bad={...config,encryptionKeys:{...config.encryptionKeys},draftEncryptionKeys:{...config.draftEncryptionKeys}};if(family==='identity-encryption')bad.encryptionKeys[config.activeKeyVersion]=Buffer.alloc(32,110);else if(family==='protected-payload-encryption')bad.draftEncryptionKeys[config.activeKeyVersion]=Buffer.alloc(32,111);else bad.hmacKey=Buffer.alloc(32,112);expect(()=>verifyKeyConfirmations(value,bad)).toThrow(/RESTORE_.*INTEGRITY_FAILED/u);});
 it.each(['id','challenge','family'] as const)('binds proofs to %s',change=>{const value=manifest();if(change==='id')value.id=randomUUID();else if(change==='challenge')value.keyChallenge=Buffer.alloc(32,113).toString('base64url');else{const a=value.keyConfirmations[0]!,b=value.keyConfirmations[1]!;[a.digest,b.digest]=[b.digest,a.digest];}expect(()=>verifyKeyConfirmations(value,config)).toThrow(/RESTORE_.*INTEGRITY_FAILED/u);});
 it('confirms HMAC even without any identity or protected payload rows',()=>{const value=manifest();Object.assign(value,createKeyConfirmations(value.id,config,[],[]));expect(value.keyConfirmations).toHaveLength(1);expect(()=>verifyKeyConfirmations(value,{...config,hmacKey:Buffer.alloc(32,115)})).toThrow('RESTORE_IDENTITY_INTEGRITY_FAILED');});
});
