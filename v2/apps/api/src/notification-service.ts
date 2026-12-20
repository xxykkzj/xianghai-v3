import type { WorkNotificationProvider } from '@hms/contracts/server';
export interface NotificationConfiguration {scopeId:string;corpId:string;agentId:string;provider:WorkNotificationProvider}
export function notificationServices(config:NotificationConfiguration|undefined){
 if(!config)return null;
 if([config.scopeId,config.corpId,config.agentId].some(value=>typeof value!=='string'||value.length<1||value.length>200))throw new Error('NOTIFICATION_CONFIG_INVALID');
 return {scopeId:config.scopeId,corpId:config.corpId,agentId:config.agentId,provider:config.provider};
}
