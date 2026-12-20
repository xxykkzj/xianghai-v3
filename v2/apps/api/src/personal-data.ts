import { createHmac, timingSafeEqual } from 'node:crypto';
import { createProtectedAuditReasonVault, createProtectedBlacklistImportVault, createProtectedPersonalExportVault, createIdentityVault, createProtectedDraftVault, createProtectedRosterImportVault } from '@hms/domain/server';
import type { IdentityVaultConfig } from '@hms/domain/server';
import { createLedgerImportVault } from '@hms/domain/server';
export interface PersonalDataConfig extends IdentityVaultConfig { readonly draftEncryptionKeys: Readonly<Record<string, Uint8Array>> }
export function personalDataConfig(env: NodeJS.ProcessEnv = process.env): PersonalDataConfig | undefined {
  const names = ['V2_PERSONAL_KEY_VERSION', 'V2_IDENTITY_ENCRYPTION_KEY', 'V2_IDENTITY_HMAC_KEY', 'V2_DRAFT_ENCRYPTION_KEY', 'V2_IDENTITY_PREVIOUS_KEYS', 'V2_DRAFT_PREVIOUS_KEYS'] as const;
  if (names.every((name) => !env[name])) return undefined;
  const version = env['V2_PERSONAL_KEY_VERSION'];
  if (!version || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(version)) throw new Error('PERSONAL_DATA_CONFIG_INVALID');
  const key = (name: string) => { const value = env[name]; if (!value || !/^[a-f0-9]{64}$/.test(value)) throw new Error('PERSONAL_DATA_CONFIG_INVALID'); return Buffer.from(value, 'hex'); };
  const previousKeys=(name:string):Record<string,Uint8Array>=>{
    const raw=env[name];if(!raw)return {};
    let value:unknown;try{if(raw.length>8192)throw new Error();value=JSON.parse(raw);}catch{throw new Error('PERSONAL_DATA_CONFIG_INVALID');}
    if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('PERSONAL_DATA_CONFIG_INVALID');
    const entries=Object.entries(value);if(entries.length>19)throw new Error('PERSONAL_DATA_CONFIG_INVALID');
    const result:Record<string,Uint8Array>=Object.create(null) as Record<string,Uint8Array>;
    for(const [oldVersion,encoded] of entries){
      if(oldVersion===version||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u).test(oldVersion)||typeof encoded!=='string'||!(/^[a-f0-9]{64}$/u).test(encoded))throw new Error('PERSONAL_DATA_CONFIG_INVALID');
      result[oldVersion]=Buffer.from(encoded,'hex');
    }
    return result;
  };
  return { activeKeyVersion: version, encryptionKeys: { ...previousKeys('V2_IDENTITY_PREVIOUS_KEYS'), [version]: key('V2_IDENTITY_ENCRYPTION_KEY') }, hmacKey: key('V2_IDENTITY_HMAC_KEY'), draftEncryptionKeys: { ...previousKeys('V2_DRAFT_PREVIOUS_KEYS'), [version]: key('V2_DRAFT_ENCRYPTION_KEY') } };
}
export function personalDataServices(config?: PersonalDataConfig) {
  if (!config) return undefined;
  const identityKeys = Object.values(config.encryptionKeys);
  for (const draftKey of Object.values(config.draftEncryptionKeys)) {
    if (draftKey.byteLength !== 32 || config.hmacKey.byteLength !== 32 || timingSafeEqual(draftKey, config.hmacKey) || identityKeys.some((key) => key.byteLength !== 32 || timingSafeEqual(draftKey, key))) throw new Error('PERSONAL_DATA_KEYS_MUST_BE_INDEPENDENT');
  }
  return {
    ledgerImports: createLedgerImportVault({ activeKeyVersion: config.activeKeyVersion, encryptionKeys: config.draftEncryptionKeys }),
    auditReasons:createProtectedAuditReasonVault({activeKeyVersion:config.activeKeyVersion,encryptionKeys:config.draftEncryptionKeys}), activeKeyVersion:config.activeKeyVersion, availableIdentityKeyVersions:Object.keys(config.encryptionKeys).sort(), personalExports:createProtectedPersonalExportVault({activeKeyVersion:config.activeKeyVersion,encryptionKeys:config.draftEncryptionKeys}), blacklistImports:createProtectedBlacklistImportVault({activeKeyVersion:config.activeKeyVersion,encryptionKeys:config.draftEncryptionKeys}), imports: createProtectedRosterImportVault({activeKeyVersion:config.activeKeyVersion,encryptionKeys:config.draftEncryptionKeys}), fingerprintImport: (bytes:Uint8Array) => createHmac('sha256',config.hmacKey).update('hms.team-roster.file.v1\0').update(bytes).digest('hex'), fingerprintRequest: (value: string) => createHmac('sha256', config.hmacKey).update('hms.reservation.request.v1\0').update(value).digest('hex'), identity: createIdentityVault(config), drafts: createProtectedDraftVault({ activeKeyVersion: config.activeKeyVersion, encryptionKeys: config.draftEncryptionKeys }) };
}
export type PersonalDataServices = NonNullable<ReturnType<typeof personalDataServices>>;
