import { createProtectedPayloadVault, type ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
export function createProtectedPersonalExportVault(config:ProtectedPayloadVaultConfig){
 const vault=createProtectedPayloadVault(config,'hms.personal-export.v1');
 return {encrypt:(payload:unknown,context:{key:string;actorId:string})=>vault.encrypt(payload,{identifiers:[context.key,context.actorId]}),decrypt:(envelope:Parameters<typeof vault.decrypt>[0],context:{key:string;actorId:string})=>vault.decrypt(envelope,{identifiers:[context.key,context.actorId]})};
}
