import { NOTIFICATION_TEMPLATE_VARIABLES, NotificationTemplateTextSchema, NotificationBusinessReferenceSchema, NotificationInternalLinkSchema, personalText, containsSensitivePersonalText, type NotificationState } from '@hms/contracts';
export type NotificationTemplateVariables=Partial<Record<(typeof NOTIFICATION_TEMPLATE_VARIABLES)[number],string>>;
export function renderNotificationTemplate(template:string,values:NotificationTemplateVariables):string{
 const parsed=NotificationTemplateTextSchema.safeParse(template);
 if(!parsed.success||/https?:\/\//i.test(template))throw new Error('通知模板含不允许的字段，请使用列出的安全变量。');
 const result=parsed.data.replace(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g,(_match:string,key:string)=>{
  const value=values[key as keyof NotificationTemplateVariables];
  if(typeof value!=='string'||value.length>500||/[\r\n{}]/.test(value))throw new Error('通知变量不符合安全格式。');
  if(key==='reservationReference'){if(!NotificationBusinessReferenceSchema.safeParse(value).success)throw new Error('通知业务编号格式无效。');}
  else if(key==='internalLink'){if(!NotificationInternalLinkSchema.safeParse(value).success)throw new Error('通知链接必须是允许的系统内记录路径。');}
  // Room numbers are administrator-entered catalog text, not generated identifiers.
  else if(key==='roomNumber'){if(!personalText(40).min(1).safeParse(value).success)throw new Error('通知房号不符合房源目录的安全格式。');}
  else if(containsSensitivePersonalText(value))throw new Error('通知变量不符合安全格式。');
  if(key==='maskedPhone'&&!/^(?:\d{3}\*{4}\d{4}|\[未登记\])$/.test(value))throw new Error('通知联系电话必须打码。');
  if(key!=='internalLink'&&/https?:\/\//i.test(value))throw new Error('通知变量不能包含外部链接。');
  return value;
 });
 if(result.length>4000)throw new Error('通知内容超过安全长度。');
 return result;
}
export const SYNTHETIC_NOTIFICATION_VARIABLES:Readonly<Required<NotificationTemplateVariables>>={reservationReference:'SYNTH-0001',roomNumber:'合成101',ruleName:'合成规则',status:'待处理',internalLink:'/reservations/00000000-0000-4000-8000-000000000001',maskedPhone:'199****0000'};
export type NotificationRecipientOutcome='PENDING'|'SUCCEEDED'|'FAILED'|'UNKNOWN'|'SKIPPED';
export function aggregateNotificationState(outcomes:readonly NotificationRecipientOutcome[]):NotificationState{
 if(outcomes.includes('UNKNOWN'))return 'UNKNOWN';
 if(outcomes.includes('PENDING'))return 'PENDING';
 if(outcomes.length===0||outcomes.includes('FAILED')||outcomes.includes('SKIPPED'))return 'FAILED';
 return 'SENT';
}
export function canRetryNotification(state:NotificationState):boolean{return state==='FAILED';}
