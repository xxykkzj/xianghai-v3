import { createProtectedPayloadVault } from './protected-payload-vault.js';
import type { EncryptedDraftPayload, ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
export type EncryptedRosterImportPayload=EncryptedDraftPayload;
export interface ProtectedRosterImportContext {readonly batchId:string;readonly actorId:string;readonly draftId:string}
export function createProtectedRosterImportVault(config:ProtectedPayloadVaultConfig){
 const vault=createProtectedPayloadVault(config,'hms.protected-roster-import.v1');
 return {encrypt:(payload:unknown,context:ProtectedRosterImportContext)=>vault.encrypt(payload,{identifiers:[context.batchId,context.actorId,context.draftId]}),decrypt:(envelope:EncryptedRosterImportPayload,context:ProtectedRosterImportContext)=>vault.decrypt(envelope,{identifiers:[context.batchId,context.actorId,context.draftId]})};
}
