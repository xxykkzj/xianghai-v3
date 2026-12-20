import { ProviderApprovalFormSchema, type ApprovalProvider, type ProviderApprovalForm } from '@hms/contracts/server';
export function createApprovalSimulator() {
 const forms = new Map<string, ProviderApprovalForm>();
 const key = (scopeId:string, instanceId:string) => JSON.stringify([scopeId,instanceId]);
 return {
  register(scopeId:string, form:ProviderApprovalForm) { forms.set(key(scopeId,form.instanceId),structuredClone(ProviderApprovalFormSchema.parse(form))); },
  async getInstance(input:Parameters<ApprovalProvider['getInstance']>[0]) {
   const value=forms.get(key(input.scopeId,input.instanceId));
   if(!value)throw new Error('SYNTHETIC_APPROVAL_NOT_FOUND');
   return structuredClone(value);
  },
  async listInstances(input:Parameters<ApprovalProvider['listInstances']>[0]) {
   const ids=[...forms.entries()].filter(([entry,form])=>entry.startsWith(JSON.stringify([input.scopeId]).slice(0,-1)+',')&&form.templateId===input.templateId&&Date.parse(form.submittedAt)>=Date.parse(input.from)&&Date.parse(form.submittedAt)<=Date.parse(input.to)).map(([,form])=>form.instanceId).sort();
   const offset=input.cursor===null?0:Number(input.cursor);
   if(!Number.isSafeInteger(offset)||offset<0)throw new Error('SYNTHETIC_APPROVAL_CURSOR_INVALID');
   return {instanceIds:ids.slice(offset,offset+2),nextCursor:offset+2<ids.length?String(offset+2):null};
  },
 } satisfies ApprovalProvider & {register:(scopeId:string,form:ProviderApprovalForm)=>void};
}
