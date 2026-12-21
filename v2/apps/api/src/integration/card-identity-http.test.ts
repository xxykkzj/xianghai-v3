import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { KeyCardsResponseSchema, OperationReceiptSchema, StayOperationResponseSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { createDevelopmentApplication } from '../dev-application.js';
import { fixture, handle } from './stay-test-fixtures.js';
let app:Awaited<ReturnType<typeof createDevelopmentApplication>>;
const origin='http://127.0.0.1:5173',frontId='00000000-0000-4000-8000-000000000002';
type Identity={cookie:string;csrf:string};let front:Identity,housekeeping:Identity;
async function login(staffId:string){const response=await app.app.inject({method:'POST',url:'/api/dev/login',headers:{origin,'idempotency-key':randomUUID()},payload:{staffId}});expect(response.statusCode).toBe(201);return {cookie:response.cookies.map(c=>`${c.name}=${c.value}`).join('; '),csrf:response.json<{csrfToken:string}>().csrfToken};}
const write=(url:string,payload:object,key=randomUUID(),who=front)=>app.app.inject({method:'POST',url:`/api${url}`,payload,headers:{origin,cookie:who.cookie,'x-csrf-token':who.csrf,'idempotency-key':key}});
async function list(stayId:string){const response=await app.app.inject({url:`/api/key-cards?stayId=${stayId}`,headers:{cookie:front.cookie}});expect(response.statusCode).toBe(200);return KeyCardsResponseSchema.parse(response.json()).cards;}
async function makeDevice(chip:string){
 const start=new Date(),end=new Date(start.valueOf()+2*86400000),f=await fixture(false,'PERSON','MANUAL',`[${businessDateAt(start)},${businessDateAt(end)})`),id=randomUUID();
 await handle.db.insertInto('key_card').values({id,room_stay_id:f.stay,room_id:f.room,source:'DEVICE',issue_kind:'NEW',chip_serial:chip,valid:`[${start.toISOString()},${end.toISOString()})`,issued_by:frontId,issued_at:start}).execute();return {...f,cardId:id};
}
beforeAll(async()=>{app=await createDevelopmentApplication({connectionString:inject('databaseUrl'),personalData:integrationPersonalDataConfig(),origin,secureCookies:false,developmentKey:'synthetic-m8-identity-http-session-key'});front=await login(frontId);housekeeping=await login('00000000-0000-4000-8000-000000000003');});afterAll(async()=>app?.close());
describe('KEY-02 KEY-03 IAM-02 actual HTTP card identity authority and receipts',()=>{
 it.each(['seal-first', 'write-first', 'concurrent'] as const)('INV-G KEY-09 serializes a card return and its seal (%s)',async order=>{
  const f=await makeDevice('synthetic-return-'+randomUUID()),key=randomUUID();
  const cardPath=`/key-cards/${f.cardId}/record-return`, receiptPath=`/reservation-operations/${key}`;
  const input={expectedVersion:1,occurrence:{kind:'NOW'},confirmedReturned:true};
  const seal=()=>write(receiptPath+'/abandon-card',{},key);
  const submit=()=>write(cardPath,input,key);
  const read=async()=>OperationReceiptSchema.parse((await app.app.inject({url:'/api'+receiptPath,headers:{cookie:front.cookie}})).json());
  expect(await read()).toEqual({state:'NOT_FOUND'});
  expect((await write(receiptPath+'/abandon-card',{},key,housekeeping)).statusCode).toBe(403);
  const [closed, sent]=order==='seal-first'?[await seal(),await submit()]:order==='write-first'?(await submit().then(async response=>[await seal(),response] as const)):await Promise.all([seal(),submit()]);
  expect(closed.statusCode,closed.body).toBe(200);
  const receipt=OperationReceiptSchema.parse(closed.json());
  expect(receipt).toMatchObject({state:'COMPLETED',status:sent.statusCode,body:sent.json()});
  expect(await read()).toEqual(receipt);
  expect((await seal()).json()).toEqual(receipt);
  expect((await submit()).json()).toEqual(sent.json());
  const succeeded=sent.statusCode===200;
  if(order!=='concurrent')expect(succeeded).toBe(order==='write-first');
  if(!succeeded)expect(sent.json()).toMatchObject({ code:'OPERATION_ABANDONED' });
  expect((await list(f.stay))[0]).toMatchObject({state:succeeded?'RETURNED':'ISSUED',version:succeeded?2:1});
  expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','=',f.cardId).where('type','=','MANUAL_RETURNED').execute()).toHaveLength(succeeded?1:0);
 });
 it('manual input is explicit printed data and displays the real issuer and time',async()=>{
  const start=new Date(),end=new Date(start.valueOf()+2*86400000),f=await fixture(false,'PERSON','MANUAL',`[${businessDateAt(start)},${businessDateAt(end)})`);
  const card={printedCardNumber:'940001',issueKind:'COPY',validFrom:start.toISOString(),validUntil:end.toISOString(),confirmedPrepared:true,replacesCardId:null},base={expectedVersion:1,expectedStayVersion:1,cards:[card],occurrence:{kind:'NOW'}};
  const accepted=await write(`/reservations/${f.id}/stays/${f.stay}/manual-cards`,base);expect(accepted.statusCode,accepted.body).toBe(200);StayOperationResponseSchema.parse(accepted.json());
  const cards=await list(f.stay);expect(cards).toHaveLength(1);expect(cards[0]).toMatchObject({printedCardNumber:'NO.940001',chipSerial:null,issueKind:'COPY',issuedBy:frontId,serial:'未登记'});expect(cards[0]!.issuedByName).toBeTruthy();expect(Date.parse(cards[0]!.issuedAt)).toBeGreaterThanOrEqual(start.valueOf());
  const {printedCardNumber:ignored,...legacy}=card;void ignored;
  for(const bad of [{...legacy,serial:'940002'},{...card,chipSerial:'fabricated-chip'}])expect((await write(`/reservations/${f.id}/stays/${f.stay}/manual-cards`,{...base,cards:[bad]})).statusCode).toBe(400);
  expect(await list(f.stay)).toHaveLength(1);
 });
 it('device printed fill repeats only the original receipt, audit and event under concurrent same-key requests',async()=>{
  const f=await makeDevice('http-chip-940003'),key=randomUUID(),body={expectedVersion:1,printedCardNumber:'940003',reason:'合成核对设备卡面'};
  const results=await Promise.all([write(`/key-cards/${f.cardId}/printed-number`,body,key),write(`/key-cards/${f.cardId}/printed-number`,body,key)]);expect(results.map(r=>r.statusCode)).toEqual([200,200]);expect(results[0]!.json()).toEqual(results[1]!.json());StayOperationResponseSchema.parse(results[0]!.json());
  const receipt=await app.app.inject({url:`/api/reservation-operations/${key}`,headers:{cookie:front.cookie}});expect(OperationReceiptSchema.parse(receipt.json())).toMatchObject({state:'COMPLETED',status:200,body:results[0]!.json()});
  expect((await list(f.stay))[0]).toMatchObject({version:2,printedCardNumber:'NO.940003',chipSerial:'http-chip-940003',issuedBy:frontId});
  expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','=',f.cardId).where('type','=','PRINTED_NUMBER_RECORDED').execute()).toHaveLength(1);
  const audit=await handle.db.selectFrom('audit_event').select(['actor_id','before_after']).where('action','=','reservation.card.printed-number').where('entity_id','=',f.id).execute();expect(audit).toHaveLength(1);expect(audit[0]).toMatchObject({actor_id:frontId,before_after:{cardId:f.cardId,printedCardNumber:'NO.940003',previousPrintedCardNumber:null}});
  expect((await write(`/key-cards/${f.cardId}/printed-number`,{...body,printedCardNumber:'940004'},key)).statusCode).toBe(409);
 });
 it('device printed fill rejects stale and unauthorized changes without changing the chip or accepting manual cards',async()=>{
  const f=await makeDevice('http-chip-940005'),body={expectedVersion:1,printedCardNumber:'940005',reason:'合成权限与版本'};
  expect((await write(`/key-cards/${f.cardId}/printed-number`,body,randomUUID(),housekeeping)).statusCode).toBe(403);
  const noCsrf=await app.app.inject({method:'POST',url:`/api/key-cards/${f.cardId}/printed-number`,headers:{origin,cookie:front.cookie,'idempotency-key':randomUUID()},payload:body});expect(noCsrf.statusCode).toBe(403);
  expect((await write(`/key-cards/${f.cardId}/printed-number`,body)).statusCode).toBe(200);
  expect((await write(`/key-cards/${f.cardId}/printed-number`,{...body,printedCardNumber:'940006'})).json()).toMatchObject({code:'STALE_VERSION'});
  expect((await write(`/key-cards/${f.cardId}/printed-number`,{...body,expectedVersion:2,printedCardNumber:'940006'})).json()).toMatchObject({code:'CARD_PRINTED_NUMBER_IMMUTABLE'});
  expect((await list(f.stay))[0]).toMatchObject({chipSerial:'http-chip-940005',printedCardNumber:'NO.940005',version:2});
  const legacyId=randomUUID();await handle.db.insertInto('key_card').values({id:legacyId,room_stay_id:f.stay,room_id:f.room,source:'MANUAL',issue_kind:'NEW',serial:'合成历史未分类号',valid:'[2099-06-01T00:00:00Z,2099-06-04T04:00:00Z)'}).execute();
  expect((await write(`/key-cards/${legacyId}/printed-number`,body)).json()).toMatchObject({code:'CARD_PRINTED_NUMBER_IMMUTABLE'});
 });
 it('two devices claiming the same printed number in different rooms commit exactly one card and audit',async()=>{
  const a=await makeDevice('http-chip-race-a'),b=await makeDevice('http-chip-race-b'),body={expectedVersion:1,printedCardNumber:'940007',reason:'合成并发补号'};
  const result=await Promise.all([write(`/key-cards/${a.cardId}/printed-number`,body),write(`/key-cards/${b.cardId}/printed-number`,body)]);expect(result.map(r=>r.statusCode).sort()).toEqual([200,409]);expect(result.find(r=>r.statusCode===409)!.json()).toMatchObject({code:'CARD_IDENTITY_CONFLICT'});
  expect(await handle.db.selectFrom('key_card').select('id').where('printed_card_number','=','NO.940007').execute()).toHaveLength(1);
  expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','in',[a.cardId,b.cardId]).where('type','=','PRINTED_NUMBER_RECORDED').execute()).toHaveLength(1);
 });
});
