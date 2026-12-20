import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createProtectedPayloadVault, PROTECTED_DRAFT_MAX_BYTES, type EncryptedDraftPayload, type ProtectedPayloadVaultConfig } from './protected-payload-vault.js';
export interface ProtectedApprovalVaultConfig extends ProtectedPayloadVaultConfig {readonly fingerprintKey:Uint8Array}
export interface ProtectedApprovalContext {readonly scopeId:string;readonly inboxId:string;readonly revisionId:string;readonly kind:'RAW'|'NORMALIZED'|'CORRECTION'}
export type EncryptedApprovalPayload=EncryptedDraftPayload;
function canonical(value:unknown,seen:Set<object>,depth:number):unknown{
 if(depth>64)throw new Error('审批内容不符合安全保存格式。');
 if(value===null||typeof value==='string'||typeof value==='boolean')return value;
 if(typeof value==='number'&&Number.isFinite(value))return value;
 if(typeof value!=='object'||seen.has(value))throw new Error('审批内容不符合安全保存格式。');
 seen.add(value);
 try{
  if(Array.isArray(value))return value.map(item=>canonical(item,seen,depth+1));
  if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw new Error('审批内容不符合安全保存格式。');
  return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>[key,canonical(item,seen,depth+1)]));
 }finally{seen.delete(value);}
}
export function createProtectedApprovalVault(config:ProtectedApprovalVaultConfig){
 if(config.fingerprintKey.byteLength!==32||Object.values(config.encryptionKeys).some(key=>key.byteLength===32&&timingSafeEqual(key,config.fingerprintKey)))throw new Error('审批加密与内容指纹必须使用独立的32字节密钥。');
 const vault=createProtectedPayloadVault(config,'hms.protected-approval.v1');const fingerprintKey=Buffer.from(config.fingerprintKey);
 const contextOf=(context:ProtectedApprovalContext)=>{
  if(!['RAW','NORMALIZED','CORRECTION'].includes(context.kind))throw new Error('审批保护上下文无效。');
  if(typeof context.scopeId!=='string'||context.scopeId.length<1||context.scopeId.length>200)throw new Error('审批保护上下文无效。');
  const scope=createHash('sha256').update('hms.approval.scope.v1\0').update(context.scopeId).digest('hex');
  return {identifiers:[scope,context.inboxId,context.revisionId,context.kind]};
 };
 return {
  encrypt:(payload:unknown,context:ProtectedApprovalContext):EncryptedApprovalPayload=>vault.encrypt(canonical(payload,new Set(),0),contextOf(context)),
  decrypt:(envelope:EncryptedApprovalPayload,context:ProtectedApprovalContext):unknown=>vault.decrypt(envelope,contextOf(context)),
  fingerprint(payload:unknown):string{
   const serialized=JSON.stringify(canonical(payload,new Set(),0));
   if(Buffer.byteLength(serialized,'utf8')>PROTECTED_DRAFT_MAX_BYTES)throw new Error('审批内容超过安全处理上限。');
   return createHmac('sha256',fingerprintKey).update('hms.approval.content-hmac.v1\0').update(serialized,'utf8').digest('hex');
  },
 };
}
