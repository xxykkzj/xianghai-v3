import { createProtectedPayloadVault, type EncryptedDraftPayload, type ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
export interface ProtectedBlacklistImportContext {readonly batchId:string;readonly actorId:string}
export function createProtectedBlacklistImportVault(config:ProtectedPayloadVaultConfig){
 const vault=createProtectedPayloadVault(config,'hms.protected-blacklist-import.v1');
 return {encrypt:(payload:unknown,context:ProtectedBlacklistImportContext)=>vault.encrypt(payload,{identifiers:[context.batchId,context.actorId]}),decrypt:(envelope:EncryptedDraftPayload,context:ProtectedBlacklistImportContext)=>vault.decrypt(envelope,{identifiers:[context.batchId,context.actorId]})};
}
