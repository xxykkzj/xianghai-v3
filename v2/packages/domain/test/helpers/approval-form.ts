import type { ApprovalMappingInput } from '@hms/contracts';
import { ProviderApprovalTableValueSchema, type ApprovalRowIdentity, type ProviderApprovalForm, type ProviderApprovalTableRow } from '@hms/contracts/server';
export const approvalTestId=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export const syntheticApprovalMapping={templateId:'synthetic-lodging',enabled:true,fields:{startDate:{key:'start'},lastNight:{key:'end'},duration:{key:'days'},table:{key:'people'}},columns:{name:{key:'name'},document:{key:'document'},gender:{key:'gender'},phone:{key:'phone'}},dateFormat:'YYYY-MM-DD',genderAliases:{male:['男','MALE'],female:['女','FEMALE']},referrerSource:'ACTUAL_SUBMITTER',documentType:'CN_ID'} satisfies ApprovalMappingInput;
export function syntheticApprovalForm(rows:readonly Record<string,string|number|boolean|null>[]=[{name:'合成住客',document:'',gender:'男',phone:''}]):{form:ProviderApprovalForm;identities:ApprovalRowIdentity[]}{
 return {form:{instanceId:'synthetic-instance',templateId:'synthetic-lodging',finalAction:'AGREE',submittedAt:'2026-10-03T00:00:00Z',submitter:{userId:'staff-synthetic',name:'合成代提人'},onBehalfSubject:{userId:'subject-synthetic',name:'合成被代提人'},fields:[{key:'start',label:'开始日期',componentType:'DateField',value:'2026-10-03'},{key:'end',label:'结束日期',componentType:'DateField',value:'2026-10-04'},{key:'days',label:'住宿时长',componentType:'NumberField',value:2},{key:'people',label:'人员名单',componentType:'TableField',value:rows.map((row,index)=>({sourceRowKey:`row-${index+1}`,originalRowNumber:index+1,cells:Object.entries(row).map(([key,value])=>({key,label:key,componentType:'TextField',value}))}))}],raw:{synthetic:true}},identities:rows.map((_,index)=>({rowId:approvalTestId(index+1),originalRowNumber:index+1,sourceRowKey:`row-${index+1}`}))};
}

export function syntheticApprovalRows(form:ProviderApprovalForm):ProviderApprovalTableRow[]{
 const field=form.fields.find(entry=>entry.key==='people');
 if(!field)throw new Error('SYNTHETIC_FORM_INVALID');
 const rows=ProviderApprovalTableValueSchema.parse(field.value);
 field.value=rows;
 return rows;
}
