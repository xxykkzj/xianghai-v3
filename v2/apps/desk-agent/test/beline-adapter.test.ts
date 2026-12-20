import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { DeviceCommandLease, DeviceCommandPayload } from '@hms/contracts';
import { BelineAdapter } from '../src/beline-adapter.js';
import { BelineHttpTransport } from '../src/beline-transport.js';
import { belineInstant, belineMinute } from '../src/beline-time.js';
import { createDeviceAdapter } from '../src/adapter-factory.js';
import { normalizeResult } from '../src/adapter.js';
import { BridgeStore } from '../src/storage.js';
import { directory } from './helpers.js';
import { rawBelineSimulator } from './beline-wire-simulator.js';
const issue:Extract<DeviceCommandPayload,{kind:'ISSUE'}>={kind:'ISSUE',lockCode:'A & 01',amount:1,issueKind:'NEW',validFrom:'2026-10-03T16:00:00.000Z',validUntil:'2026-10-07T04:00:00.000Z'};
const physical=(id='0000aB-合成')=>({card_id:id,card_no:123});
const guest=(id='0000aB-合成')=>({...physical(id),card_type:1,issue_type:1,door_id:issue.lockCode,room_no:'不是锁号',begin_time:'2026-10-04 00:00',end_time:'2026-10-07 12:00',guest_name:'SYNTHETIC_PRIVATE_GUEST'});
const card=(id='0000aB-合成')=>({chipSerial:id,validFrom:issue.validFrom,validUntil:issue.validUntil});
const lease=(payload:DeviceCommandPayload):DeviceCommandLease=>({id:randomUUID(),claimedAt:new Date().toISOString(),unknownAfter:new Date(Date.now()+360000).toISOString(),payload});
const signal=()=>new AbortController().signal;
const make=(body:unknown,status=200)=>{const wire=rawBelineSimulator([{body,status}]);return {...wire,adapter:new BelineAdapter(new BelineHttpTransport(wire.fetcher),'Asia/Shanghai')};};
const paths:string[]=[];afterEach(()=>{vi.restoreAllMocks();for(const path of paths.splice(0))rmSync(path,{recursive:true,force:true});});
describe('DEV-03 KEY-04 KEY-05 KEY-08 authoritative Beline wire adapter',()=>{
 it.each(['data','detail'] as const)('one-card %s object preserves opaque chip spelling and uses exact form minute facts',async alias=>{const f=make({code:0,message:'synthetic',[alias]:physical()});expect(await f.adapter.execute(issue,signal())).toEqual({kind:'ISSUE',outcome:'SUCCESS',errorCode:null,cards:[card()]});expect(f.calls).toHaveLength(1);expect(f.calls[0]!.fields).toEqual({category:'1',card_type:'1',issue_type:'1',door_id:issue.lockCode,begin_time:'2026-10-04 00:00',end_time:'2026-10-07 12:00',amount:'1',can_alarm:'0',use_mobile_key:'0'});expect(f.calls[0]!.url).toBe('http://127.0.0.1:18884/betech/lock/api/hotel/key/issue');});
 it('three-card COPY array keeps the single batch type and nonzero partial facts remain FAILED',async()=>{for(const [code,count] of [[0,3],[2,2],[6,2]] as const){const f=make({code,message:'SYNTHETIC_PRIVATE_MESSAGE',data:Array.from({length:count},(_,i)=>physical(`chip-${i}`))});const result=await f.adapter.execute({...issue,amount:3,issueKind:'COPY'},signal());expect(result).toMatchObject({kind:'ISSUE',outcome:code===0?'SUCCESS':'FAILED',errorCode:code===0?null:code===2?'NO_CARD':'VENDOR_ERROR'});if(result.kind!=='ISSUE')throw new Error('synthetic ISSUE expected');expect(result.cards).toEqual(Array.from({length:count},(_,i)=>card(`chip-${i}`)));expect(f.calls[0]!.fields['issue_type']).toBe('2');expect(JSON.stringify(result)).not.toMatch(/PRIVATE|guest_name|card_no/);}});
 it('matching aliases support object versus one-element array but conflicting card facts remain UNKNOWN',async()=>{const same=make({code:0,message:'synthetic',data:physical(),detail:[physical()]});expect(await same.adapter.execute(issue,signal())).toMatchObject({outcome:'SUCCESS',cards:[card()]});const conflict=make({code:0,message:'synthetic',data:physical('A'),detail:[physical('B')]});expect(await conflict.adapter.execute({...issue,amount:2},signal())).toEqual({kind:'ISSUE',outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',cards:[card('A'),card('B')]});});
 it('real duplicate occurrences are not deduplicated and malformed siblings cannot erase legal cards',async()=>{const f=make({code:0,message:'synthetic',data:[physical('A'),null,physical('A'),{card_id:123},physical('B')],detail:[physical('A'),physical('A'),physical('B')]});const raw=await f.adapter.execute({...issue,amount:3},signal());expect(raw).toEqual({kind:'ISSUE',outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',cards:[card('A'),card('A'),card('B')]});expect(normalizeResult(lease({...issue,amount:3}),raw)).toEqual(raw);});
 it('missing success cards, too many cards and overflow remain UNKNOWN with up to 100 reliable physical facts',async()=>{for(const [amount,count] of [[3,2],[1,2],[100,101]] as const){const f=make({code:0,message:'synthetic',data:Array.from({length:count},(_,i)=>physical(`chip-${i}`))});const result=await f.adapter.execute({...issue,amount},signal());expect(result).toMatchObject({outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID'});if(result.kind!=='ISSUE')throw new Error('synthetic ISSUE expected');expect(result.cards).toHaveLength(Math.min(count,100));}});
 it('HTTP error preserves reliable issue cards but never claims success',async()=>{const f=make({code:0,message:'synthetic',data:physical()},500);expect(await f.adapter.execute(issue,signal())).toEqual({kind:'ISSUE',outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',cards:[card()]});expect(f.calls).toHaveLength(1);});
 it.each([16,17,18,29])('authorization code %s is a visible failure without vendor text or retry',async code=>{const f=make({code,message:'SYNTHETIC_PRIVATE_MESSAGE'});expect(await f.adapter.execute(issue,signal())).toEqual({kind:'ISSUE',outcome:'FAILED',errorCode:'VENDOR_ERROR',cards:[]});expect(f.adapter.state()).toBe('ERROR');expect(f.calls).toHaveLength(1);});
 it('READ only projects guest-card door identity and minute validity, never guest or logical/printed card number',async()=>{const f=make({code:0,message:'synthetic',data:guest()});const result=await f.adapter.execute({kind:'READ'},signal());expect(result).toEqual({kind:'READ',outcome:'SUCCESS',errorCode:null,card:{...card(),lockCode:issue.lockCode}});expect(f.calls[0]!.fields).toEqual({can_alarm:'0'});expect(JSON.stringify(result)).not.toMatch(/PRIVATE|card_no|room_no|printed/);});
 it('READ rejects non-guest, room-number-only, impossible date and incomplete illegal-card responses',async()=>{for(const data of [{...guest(),card_type:2},{...guest(),door_id:undefined},{...guest(),begin_time:'2026-02-31 10:00'}]){const f=make({code:0,message:'synthetic',data});expect(await f.adapter.execute({kind:'READ'},signal())).toMatchObject({outcome:'UNKNOWN',card:null});}const illegal=make({code:5,message:'synthetic',data:{card_id:'opaque-illegal'}});expect(await illegal.adapter.execute({kind:'READ'},signal())).toEqual({kind:'READ',outcome:'FAILED',errorCode:'CARD_MISMATCH',card:null,observations:[{chipSerial:'opaque-illegal',lockCode:null,validFrom:null,validUntil:null,guestCard:null}]});});
 it('a legal READ fact on HTTP error stays visible but cannot authorize reconciliation',async()=>{const f=make({code:0,message:'synthetic',detail:guest()},503);expect(await f.adapter.execute({kind:'READ'},signal())).toMatchObject({outcome:'UNKNOWN',card:{...card(),lockCode:issue.lockCode}});});
 it('nonzero READ on an HTTP error retains a complete reliable observation without success',async()=>{const f=make({code:9,message:'synthetic',data:guest()},503);expect(await f.adapter.execute({kind:'READ'},signal())).toMatchObject({outcome:'UNKNOWN',card:null,observations:[{...card(),lockCode:issue.lockCode,guestCard:true}]});expect(f.adapter.state()).toBe('ERROR');});
 it('documented blank READ begin_time preserves chip, door and end without inventing a complete interval',async()=>{const f=make({code:0,message:'synthetic',data:{...guest(),begin_time:''}});expect(await f.adapter.execute({kind:'READ'},signal())).toEqual({kind:'READ',outcome:'UNKNOWN',errorCode:'UNKNOWN',card:null,observations:[{chipSerial:'0000aB-合成',lockCode:issue.lockCode,validFrom:null,validUntil:issue.validUntil,guestCard:true}]});});
 it('READ alias conflicts retain both safe observations and code2 with a chip remains an observed card, never empty',async()=>{const conflict=make({code:0,message:'synthetic',data:{...guest('A'),begin_time:''},detail:{...guest('B'),begin_time:''}});expect(await conflict.adapter.execute({kind:'READ'},signal())).toMatchObject({outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',card:null,observations:[{chipSerial:'A',validFrom:null},{chipSerial:'B',validFrom:null}]});const noCard=make({code:2,message:'synthetic',data:{card_id:'still-observed'}});expect(await noCard.adapter.execute({kind:'READ'},signal())).toEqual({kind:'READ',outcome:'FAILED',errorCode:'NO_CARD',card:null,observations:[{chipSerial:'still-observed',lockCode:null,validFrom:null,validUntil:null,guestCard:null}]});});
 it('READ invalid individual fields do not erase the remaining safe fields or copy any guest text',async()=>{const f=make({code:0,message:'synthetic',data:{...guest(),card_id:123,begin_time:'2026-02-31 10:00'}});const result=await f.adapter.execute({kind:'READ'},signal());expect(result).toMatchObject({outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',observations:[{chipSerial:null,lockCode:issue.lockCode,validFrom:null,validUntil:issue.validUntil,guestCard:true}]});expect(JSON.stringify(result)).not.toContain('PRIVATE');});
 const disable={kind:'DISABLE' as const,chipSerial:'000aB'};
 const matching={code:0,message:'synthetic',data:guest(disable.chipSerial)};
 const afterRead=(body?:unknown)=>{
  const wire=rawBelineSimulator([{body:matching},...(body?[{body}]:[])]);
  return {...wire,adapter:new BelineAdapter(new BelineHttpTransport(wire.fetcher),'Asia/Shanghai')};
 };
 it.each([
  ['different chip', {...matching,data:guest('other')}],
  ['different case', {...matching,data:guest('000AB')}],
  ['missing zeros', {...matching,data:guest('aB')}],
  ['missing chip', {...matching,data:{...matching.data,card_id:undefined}}],
  ['partial read', {...matching,data:{...matching.data,begin_time:''}}],
  ['ambiguous aliases', {...matching,detail:guest('other')}],
  ['multiple cards', {...matching,data:[matching.data,matching.data]}],
 ] as const)('DISABLE stops before writing on %s',async(_reason,body)=>{
  const f=make(body),result=await f.adapter.execute(disable,signal());
  expect(normalizeResult(lease(disable),result)).toEqual({kind:'DISABLE',outcome:'FAILED',errorCode:'CARD_MISMATCH',chipSerial:null});
  expect(f.calls.map(call=>call.url.split('/').at(-1))).toEqual(['check']);
 });
 it.each([
  ['no card',{code:2,message:'synthetic'},200,'NO_CARD'],
  ['offline',{code:22,message:'synthetic'},200,'ENCODER_OFFLINE'],
  ['vendor error',{code:16,message:'synthetic'},200,'VENDOR_ERROR'],
  ['invalid envelope',{},200,'VENDOR_PROTOCOL_INVALID'],
  ['HTTP failure',matching,503,'VENDOR_PROTOCOL_INVALID'],
 ] as const)('DISABLE retains the pre-read failure on %s',async(_reason,body,status,errorCode)=>{
  const f=make(body,status);
  expect(await f.adapter.execute(disable,signal())).toEqual({kind:'DISABLE',outcome:'FAILED',errorCode,chipSerial:null});
  expect(f.calls.map(call=>call.url.split('/').at(-1))).toEqual(['check']);
 });
 it('DISABLE still verifies the response after a matching read and never retries an uncertain write',async()=>{
  for(const [data,outcome,errorCode,chipSerial] of [
   [physical(disable.chipSerial),'SUCCESS',null,disable.chipSerial],
   [physical('different'),'UNKNOWN','CARD_MISMATCH','different'],
   [{},'UNKNOWN','VENDOR_PROTOCOL_INVALID',null],
   [undefined,'UNKNOWN','VENDOR_PROTOCOL_INVALID',null],
  ] as const){
   const f=afterRead(data?{code:0,message:'synthetic',data}:undefined);
   expect(await f.adapter.execute(disable,signal())).toEqual({kind:'DISABLE',outcome,errorCode,chipSerial});
   expect(f.calls.map(call=>call.url.split('/').at(-1))).toEqual(['check','disable']);
   expect(f.calls.map(call=>call.fields)).toEqual([{can_alarm:'0'},{can_alarm:'0'}]);
  }
 });
 it('DISABLE preserves a sole observed chip on malformed replies but never guesses between two chips',async()=>{
  for(const envelope of [{data:[{card_id:'expected'},null]},{data:{card_id:'expected'},detail:{}},{data:{card_id:'observed-other'},detail:{card_id:42}}]){
   const f=afterRead({code:0,message:'synthetic',...envelope});
   expect(await f.adapter.execute(disable,signal())).toMatchObject({outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',chipSerial:envelope.data instanceof Array?'expected':envelope.data.card_id});
  }
  const conflict=afterRead({code:0,message:'synthetic',data:{card_id:'A'},detail:{card_id:'B'}});
  expect(await conflict.adapter.execute(disable,signal())).toEqual({kind:'DISABLE',outcome:'UNKNOWN',errorCode:'VENDOR_PROTOCOL_INVALID',chipSerial:null});
 });
 it('CHECKOUT accepts documented code/message only and does not send room_no alongside door_id',async()=>{const f=make({code:0,message:'synthetic'});expect(await f.adapter.execute({kind:'CHECKOUT',lockCode:issue.lockCode},signal())).toEqual({kind:'CHECKOUT',outcome:'SUCCESS',errorCode:null});expect(f.calls[0]!.fields).toEqual({door_id:issue.lockCode});});
 it('non-minute server times and overlong door IDs are refused before any vendor request',async()=>{for(const payload of [{...issue,validFrom:'2026-10-03T16:00:00.001Z'},{...issue,validUntil:'2026-10-07T04:00:01Z'},{...issue,lockCode:'12345678901'},{kind:'CHECKOUT' as const,lockCode:'12345678901'}]){const f=make({code:0,message:'synthetic'});expect(await f.adapter.execute(payload,signal())).toMatchObject({outcome:'FAILED',errorCode:'VENDOR_PROTOCOL_INVALID'});expect(f.calls).toEqual([]);}});
 it('Asia/Shanghai is explicit, host-independent and round-trips only exact valid minute facts',()=>{expect(belineMinute(issue.validFrom)).toBe('2026-10-04 00:00');expect(belineInstant('2026-10-04 00:00')).toBe(issue.validFrom);expect(()=>belineInstant('2026-02-31 12:00')).toThrow('PROTOCOL_INVALID');expect(()=>belineMinute('2026-10-03T16:00:30Z')).toThrow('PROTOCOL_INVALID');});
 it('unsupported historical zone minutes fail during preflight, never after a card has been written',async()=>{const f=make({code:0,message:'synthetic',data:physical()});expect(await f.adapter.execute({...issue,validFrom:'1990-07-01T00:00:00Z'},signal())).toMatchObject({outcome:'FAILED',errorCode:'VENDOR_PROTOCOL_INVALID'});expect(f.calls).toHaveLength(0);expect(()=>belineInstant('1991-09-15 01:30')).toThrow('PROTOCOL_INVALID');});
 it('valid partial wire results remain durable and private through the actual normalized journal',async()=>{const f=make({code:2,message:'SYNTHETIC_PRIVATE',data:[{...physical(),guest_name:'SYNTHETIC_PRIVATE'}]}),payload={...issue,amount:2},command=lease(payload),result=normalizeResult(command,await f.adapter.execute(payload,signal())),path=directory();paths.push(path);let store=new BridgeStore(path);store.begin(command);store.finish(command.id,result);store.close();store=new BridgeStore(path);try{expect(store.get(command.id)?.result).toEqual(result);expect(JSON.stringify(store.get(command.id))).not.toContain('PRIVATE');}finally{store.close();}});
});
describe('DEV-04 Beline readiness and explicit configuration',()=>{
 it('configuration alone is UNKNOWN; silent no-card self-check permits work, failures recover on the next bounded probe',async()=>{let now=0;const wire=rawBelineSimulator([{body:{code:2,message:'synthetic'}},{body:{code:17,message:'synthetic'}},{body:{code:2,message:'synthetic'}}]),adapter=new BelineAdapter(new BelineHttpTransport(wire.fetcher),'Asia/Shanghai',()=>now);expect(adapter.state()).toBe('UNKNOWN');await adapter.probe(signal());expect(adapter.state()).toBe('READY');await adapter.probe(signal());expect(wire.calls).toHaveLength(1);now=20000;await adapter.probe(signal());expect(adapter.state()).toBe('ERROR');now=40000;await adapter.probe(signal());expect(adapter.state()).toBe('READY');expect(wire.calls.every(call=>call.url.endsWith('/key/check')&&JSON.stringify(call.fields)===JSON.stringify({can_alarm:'0'}))).toBe(true);});
 it.each([16,17,18,29])('self-check authorization error %s never advertises READY',async code=>{const f=make({code,message:'synthetic'});await f.adapter.probe(signal());expect(f.adapter.state()).toBe('ERROR');expect(f.calls).toHaveLength(1);});
 it('default/offline configurations never create a real adapter or use global vendor fetch in test mode',()=>{const fetcher=vi.fn<typeof fetch>();expect(createDeviceAdapter(null,false,fetcher).label).toBe('DISABLED');expect(createDeviceAdapter({adapter:'DISABLED'},false,fetcher).state()).toBe('OFFLINE');expect(()=>createDeviceAdapter({adapter:'BELINE'},false,fetcher)).toThrow('CONFIG_INVALID');expect(()=>createDeviceAdapter({adapter:'BELINE',belineTimeZone:'Asia/Shanghai'},true,fetcher)).toThrow('CONFIG_INVALID');expect(createDeviceAdapter({adapter:'BELINE',belineTimeZone:'Asia/Shanghai'},false,fetcher).state()).toBe('UNKNOWN');expect(fetcher).not.toHaveBeenCalled();});
 it('protected pairing persists explicit vendor timezone across restart and never invents it for old disabled records',()=>{const path=directory();paths.push(path);let store=new BridgeStore(path);const pending=store.beginPair({origin:'https://bridge.invalid',pairingCode:'s'.repeat(43),adapter:'BELINE',belineTimeZone:'Asia/Shanghai',testMode:false},'0.8.0');store.close();store=new BridgeStore(path);try{expect(store.credentials()).toEqual(pending);const active=store.completePair(randomUUID());expect(active).toMatchObject({adapter:'BELINE',belineTimeZone:'Asia/Shanghai'});store.revoke();expect(store.credentials()).toMatchObject({adapter:'BELINE',belineTimeZone:'Asia/Shanghai',state:'REVOKED'});}finally{store.close();}const legacy=directory();paths.push(legacy);const old=new BridgeStore(legacy);try{old.beginPair({origin:'https://bridge.invalid',pairingCode:'s'.repeat(43),adapter:'DISABLED',testMode:false},'0.8.0');expect(old.credentials()).not.toHaveProperty('belineTimeZone');}finally{old.close();}});
});
