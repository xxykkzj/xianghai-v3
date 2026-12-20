import { createProtectedPayloadVault, type ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
/** Reasons may contain accidentally pasted identifiers; keep the full explanation recoverable only with the server key. */
export function createProtectedAuditReasonVault(config:ProtectedPayloadVaultConfig){
 const vault=createProtectedPayloadVault(config,'hms.personal-audit-reason.v1');
 return {encrypt:(payload:{reason:string;occurrenceReason?:string},context:{eventId:string;actorId:string})=>vault.encrypt(payload,{identifiers:[context.eventId,context.actorId]}),decrypt:(envelope:Parameters<typeof vault.decrypt>[0],context:{eventId:string;actorId:string})=>vault.decrypt(envelope,{identifiers:[context.eventId,context.actorId]})};
}
