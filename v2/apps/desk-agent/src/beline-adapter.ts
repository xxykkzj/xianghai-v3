import { isDeepStrictEqual } from 'node:util';
import { DeviceChipSerialSchema, DeviceCommandPayloadSchema, type DeviceCommandPayload, type DeviceCommandResult, type DeviceReadObservation } from '@hms/contracts';
import type { DeviceAdapter } from './adapter.js';
import { BelineHttpTransport, type UninterpretedBelineReply } from './beline-transport.js';
import { belineInstant, belineMinute } from './beline-time.js';
import { BridgeError } from './safety.js';
type Envelope=UninterpretedBelineReply['envelope'];
type Written={chipSerial:string;validFrom:string;validUntil:string};
const record=(value:unknown):Record<string,unknown>|null=>typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:null;
const chip=(value:unknown):string|null=>{const parsed=DeviceChipSerialSchema.safeParse(value);return parsed.success?parsed.data:null;};
const vendorError=(code:number):'NO_CARD'|'ENCODER_OFFLINE'|'CARD_MISMATCH'|'VENDOR_ERROR'=>code===2?'NO_CARD':[1,22,27].includes(code)?'ENCODER_OFFLINE':[3,5,9,14,15,23,24,25,28].includes(code)?'CARD_MISMATCH':'VENDOR_ERROR';
function empty(payload:DeviceCommandPayload,outcome:'FAILED'|'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID'|'NETWORK_TIMEOUT'|'SERVICE_STOPPED'|'UNKNOWN'|'ENCODER_OFFLINE'):DeviceCommandResult {const common={kind:payload.kind,outcome,errorCode};switch(payload.kind){case 'ISSUE':return {...common,kind:'ISSUE',cards:[]};case 'READ':return {...common,kind:'READ',card:null};case 'DISABLE':return {...common,kind:'DISABLE',chipSerial:null};case 'CHECKOUT':return {...common,kind:'CHECKOUT'};}}
function aliases(envelope:Envelope):unknown[]{const values:unknown[]=[];if(Object.hasOwn(envelope,'data'))values.push(envelope.data);if(Object.hasOwn(envelope,'detail'))values.push(envelope.detail);return values;}
function list(value:unknown):unknown[]{return Array.isArray(value)?value:value===undefined||value===null?[]:[value];}
function writeFacts(value:unknown,payload:Extract<DeviceCommandPayload,{kind:'ISSUE'}>){let bad=false;const cards:Written[]=[];for(const item of list(value)){const row=record(item),id=chip(row?.['card_id']);if(!row||!id){bad=true;continue;}cards.push({chipSerial:id,validFrom:payload.validFrom,validUntil:payload.validUntil});}return {cards,bad};}
/** Merge aliases by maximum multiplicity. Repeated cards within either true array remain repeated. */
function mergeAliases(groups:Written[][]):Written[]{const merged:Written[]=[];for(const group of groups){const seen=new Map<string,number>();for(const fact of group){const key=JSON.stringify(fact),occurrence=(seen.get(key)??0)+1;seen.set(key,occurrence);if(merged.filter(existing=>isDeepStrictEqual(existing,fact)).length<occurrence)merged.push(fact);}}return merged;}
function guestCard(value:unknown){const row=record(value),id=chip(row?.['card_id']);if(!row||!id||row['card_type']!==1||typeof row['door_id']!=='string'||!row['door_id'].length||row['door_id'].length>10||row['door_id'].trim()!==row['door_id'])throw new BridgeError('PROTOCOL_INVALID');const validFrom=belineInstant(row['begin_time']),validUntil=belineInstant(row['end_time']);if(Date.parse(validFrom)>=Date.parse(validUntil))throw new BridgeError('PROTOCOL_INVALID');return {chipSerial:id,lockCode:row['door_id'],validFrom,validUntil};}
function readObservation(value: unknown): { fact: DeviceReadObservation | null; bad: boolean } {
 const row=record(value);if(!row)return {fact:null,bad:value!==undefined&&value!==null};
 let bad=false;
 const missing=(value:unknown)=>value===undefined||value===null||value==='';
 const id=chip(row['card_id']);if(!missing(row['card_id'])&&!id)bad=true;
 const door=row['door_id'];let lockCode:string|null=null;
 if(!missing(door)){if(typeof door==='string'&&door.length<=10&&door.trim()===door&&!/[\u0000-\u001f\u007f-\u009f]/u.test(door))lockCode=door;else bad=true;}
 const instant=(value:unknown):string|null=>{if(missing(value))return null;try{return belineInstant(value);}catch{bad=true;return null;}};
 const validFrom=instant(row['begin_time']),validUntil=instant(row['end_time']);
 let guestCard:boolean|null=null;if(!missing(row['card_type'])){if(typeof row['card_type']==='number'&&Number.isSafeInteger(row['card_type'])&&row['card_type']>0)guestCard=row['card_type']===1;else bad=true;}
 const fact={chipSerial:id,lockCode,validFrom,validUntil,guestCard};
 return {fact:Object.values(fact).some(field=>field!==null)?fact:null,bad};
}
function readFacts(value:unknown){const items=list(value),facts:DeviceReadObservation[]=[];let bad=items.length>1;for(const item of items){const parsed=readObservation(item);bad ||= parsed.bad;if(parsed.fact)facts.push(parsed.fact);}return {facts,bad};}
function readResult(reply:UninterpretedBelineReply):Extract<DeviceCommandResult,{kind:'READ'}>{
 const {envelope,httpStatus}=reply,httpOkay=httpStatus>=200&&httpStatus<300,groups=aliases(envelope).map(readFacts);
 const conflict=groups.length>1&&!isDeepStrictEqual(groups[0],groups[1]);
 const observations:DeviceReadObservation[]=[];for(const group of groups)for(const fact of group.facts)if(!observations.some(existing=>isDeepStrictEqual(existing,fact)))observations.push(fact);
 const bad=groups.some(group=>group.bad)||observations.length>2,first=observations[0];
 if(envelope.code===0&&!bad&&!conflict&&observations.length===1&&first?.guestCard===true&&first.chipSerial!==null&&first.lockCode!==null&&first.validFrom!==null&&first.validUntil!==null&&Date.parse(first.validFrom)<Date.parse(first.validUntil)){
  const {chipSerial,lockCode,validFrom,validUntil}=first;
  return {kind:'READ',outcome:httpOkay?'SUCCESS':'UNKNOWN',errorCode:httpOkay?null:'VENDOR_PROTOCOL_INVALID',card:{chipSerial,lockCode,validFrom,validUntil}};
 }
 return {kind:'READ',outcome:envelope.code===0||!httpOkay?'UNKNOWN':'FAILED',errorCode:!httpOkay||bad||conflict?'VENDOR_PROTOCOL_INVALID':envelope.code!==0?vendorError(envelope.code):first?.guestCard===false?'CARD_MISMATCH':'UNKNOWN',card:null,...(observations.length?{observations:observations.slice(0,2)}:{})};
}
function single(value:unknown):unknown {if(Array.isArray(value)){if(value.length!==1)throw new BridgeError('PROTOCOL_INVALID');return value[0];}return value;}
function interpret(payload:DeviceCommandPayload,reply:UninterpretedBelineReply):DeviceCommandResult {
 const {envelope,httpStatus}=reply,values=aliases(envelope),httpOkay=httpStatus>=200&&httpStatus<300;
 if(payload.kind==='ISSUE'){
  const groups=values.map(value=>writeFacts(value,payload)),all=mergeAliases(groups.map(group=>group.cards));
  const conflict=groups.length>1&&!isDeepStrictEqual(groups[0],groups[1]);
  const bad=groups.some(group=>group.bad)||conflict||all.length>100||all.length>payload.amount||new Set(all.map(card=>card.chipSerial)).size!==all.length||(envelope.code===0&&all.length!==payload.amount);
  return {kind:'ISSUE',outcome:!httpOkay||bad?'UNKNOWN':envelope.code===0?'SUCCESS':'FAILED',errorCode:!httpOkay||bad?'VENDOR_PROTOCOL_INVALID':envelope.code===0?null:vendorError(envelope.code),cards:all.slice(0,100)};
 }
 if(payload.kind==='CHECKOUT'){
  if(!httpOkay)return empty(payload,'UNKNOWN','VENDOR_PROTOCOL_INVALID');
  if(values.some(value=>value!==undefined&&value!==null))return empty(payload,'UNKNOWN','VENDOR_PROTOCOL_INVALID');
  return {kind:'CHECKOUT',outcome:envelope.code===0?'SUCCESS':'FAILED',errorCode:envelope.code===0?null:vendorError(envelope.code)};
 }
 if(payload.kind==='DISABLE'){
  const groups=values.map(value=>{const items=list(value);let bad=items.length>1;const ids:string[]=[];for(const item of items){const id=chip(record(item)?.['card_id']);if(id)ids.push(id);else bad=true;}return {ids,bad};});
  const observed=[...new Set(groups.flatMap(group=>group.ids))],id=observed.length===1?observed[0]!:null;
  const malformed=groups.some(group=>group.bad)||(groups.length>1&&!isDeepStrictEqual(groups[0],groups[1]));
  // Preserve a unique returned identity even when siblings are damaged; never choose between conflicting chips.
  if(!httpOkay||malformed||observed.length>1||envelope.code===0&&!id)return {kind:'DISABLE',outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',chipSerial:id};
  if(id&&id!==payload.chipSerial)return {kind:'DISABLE',outcome:'UNKNOWN',errorCode:'CARD_MISMATCH',chipSerial:id};
  return {kind:'DISABLE',outcome:envelope.code===0?'SUCCESS':'FAILED',errorCode:envelope.code===0?null:vendorError(envelope.code),chipSerial:id};
 }
 return readResult(reply);
}
/** Enabled only with an explicit local Asia/Shanghai deployment agreement; the manual does not specify a zone. */
export class BelineAdapter implements DeviceAdapter {
 readonly label='BELINE' as const;
 private health:'READY'|'OFFLINE'|'ERROR'|'UNKNOWN'='UNKNOWN';
 private nextProbe=0;
 constructor(private readonly transport:BelineHttpTransport,readonly timeZone:'Asia/Shanghai',private readonly now:()=>number=()=>performance.now()){if(timeZone!=='Asia/Shanghai')throw new BridgeError('CONFIG_INVALID');}
 state(){return this.health;}
 async probe(signal:AbortSignal):Promise<void>{
  if(this.now()<this.nextProbe)return;this.nextProbe=this.now()+20000;
  try{const reply=await this.transport.request('READ',{can_alarm:'0'},signal),values=aliases(reply.envelope);let compatible=true;
   if(values.length>1){try{compatible=isDeepStrictEqual(guestCard(single(values[0])),guestCard(single(values[1])));}catch{compatible=isDeepStrictEqual(values[0],values[1]);}}
   if(reply.httpStatus<200||reply.httpStatus>=300||!compatible){this.health='ERROR';return;}
   if(reply.envelope.code===2){this.health='READY';return;}
   if(reply.envelope.code===0){const card=record(single(values[0]));this.health=card&&chip(card['card_id'])&&Number.isInteger(card['card_type'])?'READY':'ERROR';return;}
   this.health=[1,22,27].includes(reply.envelope.code)?'OFFLINE':'ERROR';
  }catch(error){this.health=error instanceof BridgeError&&['TRANSPORT_FAILED','TRANSPORT_TIMEOUT'].includes(error.code)?'OFFLINE':'ERROR';}
 }
 async execute(input:DeviceCommandPayload,signal:AbortSignal):Promise<DeviceCommandResult>{
  const parsed=DeviceCommandPayloadSchema.safeParse(input);if(!parsed.success)throw new BridgeError('PROTOCOL_INVALID');const payload=parsed.data;let fields:Record<string,string>;
  try{if((payload.kind==='ISSUE'||payload.kind==='CHECKOUT')&&payload.lockCode.length>10)throw new BridgeError('PROTOCOL_INVALID');
   switch(payload.kind){case 'ISSUE':fields={category:'1',card_type:'1',issue_type:payload.issueKind==='NEW'?'1':'2',door_id:payload.lockCode,begin_time:belineMinute(payload.validFrom),end_time:belineMinute(payload.validUntil),amount:String(payload.amount),can_alarm:'0',use_mobile_key:'0'};break;case 'CHECKOUT':fields={door_id:payload.lockCode};break;default:fields={can_alarm:'0'};}
  }catch{return empty(payload,'FAILED','VENDOR_PROTOCOL_INVALID');}
  try{const reply=await this.transport.request(payload.kind,fields,signal),wirePayload=payload.kind==='ISSUE'?{...payload,validFrom:belineInstant(fields['begin_time']),validUntil:belineInstant(fields['end_time'])}:payload,result=interpret(wirePayload,reply);this.health=result.outcome==='UNKNOWN'?'ERROR':reply.httpStatus>=200&&reply.httpStatus<300?(reply.envelope.code===0||reply.envelope.code===2?'READY':[1,22,27].includes(reply.envelope.code)?'OFFLINE':'ERROR'):'ERROR';return result;}
  catch(error){this.health=error instanceof BridgeError&&['TRANSPORT_FAILED','TRANSPORT_TIMEOUT'].includes(error.code)?'OFFLINE':'ERROR';return empty(payload,'UNKNOWN',error instanceof BridgeError&&error.code==='STOPPED'?'SERVICE_STOPPED':error instanceof BridgeError&&error.code==='TRANSPORT_TIMEOUT'?'NETWORK_TIMEOUT':'VENDOR_PROTOCOL_INVALID');}
 }
}
