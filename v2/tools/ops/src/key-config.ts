import { timingSafeEqual } from 'node:crypto';
import type { PersonalDataConfig } from '../../../apps/api/src/personal-data.js';
import type { BackupKeys } from './backup.js';
export function backupKeyConfig(personal:PersonalDataConfig,environment:NodeJS.ProcessEnv=process.env):BackupKeys{
 const version=environment['V2_BACKUP_KEY_VERSION'],active=environment['V2_BACKUP_KEY'];if(!version||!/^[A-Za-z0-9._-]{1,64}$/u.test(version)||!active||!/^[a-f0-9]{64}$/u.test(active))throw new Error('OPS_KEY_INVALID');
 const old:unknown=JSON.parse(environment['V2_BACKUP_PREVIOUS_KEYS']??'{}');if(!old||typeof old!=='object'||Array.isArray(old)||Object.keys(old).length>19)throw new Error('OPS_KEY_INVALID');
 const keys:Record<string,Uint8Array>=Object.create(null) as Record<string,Uint8Array>;for(const [name,value] of Object.entries(old)){if(name===version||!/^[A-Za-z0-9._-]{1,64}$/u.test(name)||typeof value!=='string'||!/^[a-f0-9]{64}$/u.test(value))throw new Error('OPS_KEY_INVALID');keys[name]=Buffer.from(value,'hex');}keys[version]=Buffer.from(active,'hex');const result={activeVersion:version,keys};assertBackupKeyIsolation(result,personal);return result;
}

export function assertBackupKeyIsolation(keys:BackupKeys,personal:PersonalDataConfig,confirmationKey?:Uint8Array){
 const masters=Object.values(keys.keys),personalKeys=[personal.hmacKey,...Object.values(personal.encryptionKeys),...Object.values(personal.draftEncryptionKeys)];
 if(!Object.hasOwn(keys.keys,keys.activeVersion)||!keys.keys[keys.activeVersion]||[...masters,...personalKeys,...(confirmationKey?[confirmationKey]:[])].some(value=>value.byteLength!==32))throw new Error('OPS_KEY_INVALID');
 if(masters.some(master=>personalKeys.some(value=>timingSafeEqual(master,value)))||confirmationKey&&[...masters,...personalKeys].some(value=>timingSafeEqual(confirmationKey,value)))throw new Error('OPS_KEYS_MUST_BE_INDEPENDENT');
}
