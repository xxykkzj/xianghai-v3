import { createProtectedPayloadVault } from './protected-payload-vault.js';
export { PROTECTED_DRAFT_MAX_BYTES } from './protected-payload-vault.js';
export type { EncryptedDraftPayload, ProtectedPayloadVaultConfig as ProtectedDraftVaultConfig } from './protected-payload-vault.js';
import type { EncryptedDraftPayload, ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
export interface ProtectedDraftContext {readonly draftId:string;readonly actorId:string}
export function createProtectedDraftVault(config:ProtectedPayloadVaultConfig){
 const vault=createProtectedPayloadVault(config,'hms.protected-draft.v1');
 return {encrypt:(payload:unknown,context:ProtectedDraftContext)=>vault.encrypt(payload,{identifiers:[context.draftId,context.actorId]}),decrypt:(envelope:EncryptedDraftPayload,context:ProtectedDraftContext)=>vault.decrypt(envelope,{identifiers:[context.draftId,context.actorId]})};
}
