import type { JsonValue } from '@hms/db';
import { protectedStayReasonText } from './stay-reasons.js';
const systemReasons=new Set(['前台登记退房','整房退房时结束未到安排','超过已配置的未到判定时间','未到规则结束剩余待入住安排','实际入住历史保留；结束剩余待到安排',protectedStayReasonText]);
export const historicalReleaseReasonText='该操作理由不在普通页面显示，请按住宿记录受控核对。';
export function safeReleaseReason(reason:string|null):string|null{return reason===null?null:systemReasons.has(reason)?reason:historicalReleaseReasonText;}
function object(value:JsonValue|undefined):value is Record<string,JsonValue>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
export function safeReservationReasonResponse(body:JsonValue):JsonValue{
 if(!object(body)||!object(body['reservation']))return body;
 const reservation=body['reservation'];if(!Array.isArray(reservation['stays']))return body;
 return {...body,reservation:{...reservation,stays:reservation['stays'].map(stay=>{
  if(!object(stay)||!Array.isArray(stay['occupants']))return stay;
  return {...stay,occupants:stay['occupants'].map(occupant=>object(occupant)&&typeof occupant['releaseReason']==='string'?{...occupant,releaseReason:safeReleaseReason(occupant['releaseReason'])}:occupant)};
 })}};
}
