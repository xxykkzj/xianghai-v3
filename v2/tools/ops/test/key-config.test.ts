import { createBackup,restoreBackup } from '../src/backup.js';
import { expect,it } from 'vitest';
import { integrationPersonalDataConfig } from '../../../apps/api/src/integration/personal-data-test-config.js';
import { backupKeyConfig,assertBackupKeyIsolation } from '../src/key-config.js';
const personal=integrationPersonalDataConfig(),version=personal.activeKeyVersion;
const environment={V2_BACKUP_KEY_VERSION:'backup-v1',V2_BACKUP_KEY:Buffer.alloc(32,91).toString('hex')};
it.each(['identity','hmac','draft','old-identity','old-draft'] as const)('OPS-03 backup master rejects %s key reuse before any IO',source=>{
 const value=source.includes('identity')?personal.encryptionKeys[version]!:source==='hmac'?personal.hmacKey:personal.draftEncryptionKeys[version]!;
 const old=source.startsWith('old-');const config=old?{...personal,encryptionKeys:{...personal.encryptionKeys,...(source==='old-identity'?{'retained-old':Buffer.alloc(32,97)}:{})},draftEncryptionKeys:{...personal.draftEncryptionKeys,...(source==='old-draft'?{'retained-old':Buffer.alloc(32,97)}:{})}}:personal;
 const env=old?{...environment,V2_BACKUP_PREVIOUS_KEYS:JSON.stringify({'old-backup':Buffer.alloc(32,97).toString('hex')})}:{...environment,V2_BACKUP_KEY:Buffer.from(value).toString('hex')};
 expect(()=>backupKeyConfig(config,env)).toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');
});
it('OPS-03 preserves explicit independent current and old backup keys',()=>{expect(backupKeyConfig(personal,{...environment,V2_BACKUP_PREVIOUS_KEYS:JSON.stringify({'old-backup':Buffer.alloc(32,98).toString('hex')})}).activeVersion).toBe('backup-v1');});

it('OPS-04 confirmation key cannot reuse any backup or personal key',()=>{const keys=backupKeyConfig(personal,environment);expect(()=>assertBackupKeyIsolation(keys,personal,keys.keys['backup-v1']!)).toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');expect(()=>assertBackupKeyIsolation(keys,personal,personal.hmacKey)).toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');expect(()=>assertBackupKeyIsolation(keys,personal,Buffer.alloc(32,95))).not.toThrow();});

it('OPS-03 low-level backup and restore reject shared keys before parsing a URL or opening storage',async()=>{
 const keys={activeVersion:'backup-v1',keys:{'backup-v1':personal.hmacKey}},base={connectionString:'deliberately-not-a-database-url',purpose:'test' as const,directory:'/not-used',keys,personal};
 await expect(createBackup(base)).rejects.toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');
 await expect(restoreBackup({...base,markerToken:'synthetic-only-marker-for-this-test',backupId:'not-used',expectedArchiveSha:'a'.repeat(64),expectedSourceMarkerToken:'synthetic-only-marker-for-this-test'})).rejects.toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');
});

it.each(['__proto__','constructor','toString'])('OPS-03 special version %s stays an own enumerable key and cannot bypass isolation',name=>{
 const shared=Buffer.from(personal.hmacKey).toString('hex');
 expect(()=>backupKeyConfig(personal,{...environment,V2_BACKUP_KEY_VERSION:name,V2_BACKUP_KEY:shared})).toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');
 expect(()=>backupKeyConfig(personal,{...environment,V2_BACKUP_PREVIOUS_KEYS:JSON.stringify(Object.fromEntries([[name,shared]]))})).toThrow('OPS_KEYS_MUST_BE_INDEPENDENT');
 const accepted=backupKeyConfig(personal,{...environment,V2_BACKUP_PREVIOUS_KEYS:JSON.stringify(Object.fromEntries([[name,Buffer.alloc(32,98).toString('hex')]]))});
 expect(Object.hasOwn(accepted.keys,name)).toBe(true);expect(Object.keys(accepted.keys)).toContain(name);
});
