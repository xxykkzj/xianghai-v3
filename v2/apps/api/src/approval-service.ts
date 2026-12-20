import type { ApprovalProvider, ApprovalStreamProvider } from '@hms/contracts/server';
import { createProtectedApprovalVault } from '@hms/domain/server';
export interface ApprovalConfiguration {
 readonly scopeId:string;readonly corpId?:string;readonly provider:ApprovalProvider;readonly stream?:ApprovalStreamProvider;readonly activeKeyVersion:string;
 readonly encryptionKeys:Readonly<Record<string,Uint8Array>>;readonly fingerprintKey:Uint8Array;
}
export function approvalServices(config?:ApprovalConfiguration){
 if(!config)return undefined;
 if(!config.scopeId||config.scopeId.length>200)throw new Error('APPROVAL_CONFIG_INVALID');
 return {scopeId:config.scopeId,corpId:config.corpId,provider:config.provider,stream:config.stream,vault:createProtectedApprovalVault(config)};
}
export type ApprovalServices=NonNullable<ReturnType<typeof approvalServices>>;
