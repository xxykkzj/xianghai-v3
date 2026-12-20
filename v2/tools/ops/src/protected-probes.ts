import { createProtectedApprovalVault, type EncryptedDraftPayload, type ProtectedApprovalContext } from '@hms/domain/server';
import type { PoolClient } from 'pg';
import { personalDataServices, type PersonalDataConfig } from '../../../apps/api/src/personal-data.js';
export interface ProtectedProbe {kind:'draft'|'roster'|'blacklist'|'export'|'reason'|'approval';envelope:EncryptedDraftPayload;identifiers:string[]}
function decrypt(probe:ProtectedProbe,config:PersonalDataConfig){
 const services=personalDataServices(config);if(!services)throw new Error();const [id='',actor='',extra='',kind='']=probe.identifiers;
 switch(probe.kind){
  case 'draft':services.drafts.decrypt(probe.envelope,{draftId:id,actorId:actor});break;
  case 'roster':services.imports.decrypt(probe.envelope,{batchId:id,actorId:actor,draftId:extra});break;
  case 'blacklist':services.blacklistImports.decrypt(probe.envelope,{batchId:id,actorId:actor});break;
  case 'export':services.personalExports.decrypt(probe.envelope,{key:id,actorId:actor});break;
  case 'reason':services.auditReasons.decrypt(probe.envelope,{eventId:id,actorId:actor});break;
  case 'approval':createProtectedApprovalVault({activeKeyVersion:config.activeKeyVersion,encryptionKeys:config.draftEncryptionKeys,fingerprintKey:config.hmacKey}).decrypt(probe.envelope,{scopeId:id,inboxId:actor,revisionId:extra,kind:kind as ProtectedApprovalContext['kind']});break;
  default:throw new Error();
 }
}
export function verifyProtectedProbes(probes:readonly ProtectedProbe[],config:PersonalDataConfig){try{for(const probe of probes)decrypt(probe,config);}catch{throw new Error('RESTORE_PROTECTED_DATA_INTEGRITY_FAILED');}}
/** Every envelope is authenticated in the frozen snapshot. Keep one encrypted sample
 * per namespace/key version, so missing old keys fail before an empty target is touched. */
async function inspectProtected(client:PoolClient,config:PersonalDataConfig,visit:(probe:ProtectedProbe)=>void){
 const queries:Array<[ProtectedProbe['kind'],string]>=[
  ['draft','SELECT payload_encrypted AS envelope,ARRAY[id::text,actor_id::text] AS identifiers FROM reservation_draft WHERE payload_encrypted IS NOT NULL'],
  ['roster','SELECT payload_encrypted AS envelope,ARRAY[id::text,actor_id::text,draft_id::text] AS identifiers FROM team_roster_import_batch WHERE payload_encrypted IS NOT NULL'],
  ['blacklist','SELECT payload_encrypted AS envelope,ARRAY[id::text,actor_id::text] AS identifiers FROM blacklist_import_batch'],
  ['export','SELECT payload_encrypted AS envelope,ARRAY[id::text,actor_id::text] AS identifiers FROM personal_export'],
  ['reason',"SELECT before_after->'reasonProtected' AS envelope,ARRAY[coalesce(before_after->>'reasonEventId',id::text),actor_id::text] AS identifiers FROM audit_event WHERE before_after ? 'reasonProtected'"],
  ['reason',"SELECT details->'reasonProtected' AS envelope,ARRAY[coalesce(details->>'reasonEventId',id::text),actor_id::text] AS identifiers FROM reservation_event WHERE details ? 'reasonProtected'"],
  ['approval','SELECT r.payload_encrypted AS envelope,ARRAY[i.scope_id,i.id::text,r.id::text,r.kind] AS identifiers FROM approval_payload_revision r JOIN approval_inbox i ON i.id=r.inbox_id'],
 ];
 for(const [kind,query] of queries){
  await client.query(`DECLARE ops_protected NO SCROLL CURSOR FOR ${query}`);
  try{for(;;){const rows=await client.query<{envelope:EncryptedDraftPayload;identifiers:string[]}>('FETCH FORWARD 5 FROM ops_protected');if(!rows.rows.length)break;for(const row of rows.rows){const probe={kind,...row};verifyProtectedProbes([probe],config);visit(probe);}}}finally{await client.query('CLOSE ops_protected');}
 }
}
export async function protectedProbes(client:PoolClient,config:PersonalDataConfig){
 const result=new Map<string,ProtectedProbe>();await inspectProtected(client,config,probe=>result.set(`${probe.kind}:${probe.envelope.keyVersion}`,probe));return [...result.values()];
}
/** Authenticate every original AAD-bound envelope, retaining only distinct versions.
 * V2 manifests never contain business payload samples. */
export async function protectedKeyVersions(client:PoolClient,config:PersonalDataConfig){
 const result=new Set<string>();await inspectProtected(client,config,probe=>result.add(probe.envelope.keyVersion));return [...result].sort();
}
