import type { EncryptedDraftPayload } from '@hms/domain/server';
import { protectedStayReasonText } from '../stay-reasons.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { recordCardPrintedNumber } from '../card-identity.js';
import { describe, expect, it } from 'vitest';
import { recordManualCards, readCards, mutateCard } from '../stay-cards.js';
import { actor, command, fixture, handle, current, now, later, occurrence, reasonServices } from './stay-test-fixtures.js';
const card=(printedCardNumber:string,issueKind:'NEW'|'COPY'='NEW')=>({printedCardNumber,issueKind,validFrom:'2099-06-01T00:00:00Z',validUntil:'2099-06-04T04:00:00Z',confirmedPrepared:true as const,replacesCardId:null});
const record=async(f:Awaited<ReturnType<typeof fixture>>,cards:ReturnType<typeof card>[])=>command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards,occurrence},now));
describe('KEY-02 KEY-03 KEY-07 explicit physical card identities',()=>{
 it('KEY-07 manual first COPY records the real operation without requiring NEW',async()=>{
  const f=await fixture(false,'PERSON','MANUAL');await record(f,[card('910001','COPY')]);
  const result=await command(db=>readCards(db,{stayId:f.stay}));expect(result.cards).toHaveLength(1);expect(result.cards[0]).toMatchObject({issueKind:'COPY',printedCardNumber:'NO.910001'});
 });
 it('KEY-07 one actual all-NEW manual batch keeps both NEW cards issued',async()=>{
  const f=await fixture(false,'PERSON','MANUAL');await record(f,[card('910002'),card('910003')]);
  const result=await command(db=>readCards(db,{stayId:f.stay}));expect(result.cards.map(c=>c.issueKind)).toEqual(['NEW','NEW']);expect(result.cards.every(c=>c.state==='ISSUED')).toBe(true);
 });
 it('KEY-02 canonical printed identity in another room must be resolved before reissue',async()=>{
  const first=await fixture(false,'PERSON','MANUAL'),next=await fixture(false,'PERSON','MANUAL');await record(first,[card('910004')]);
  await expect(record(next,[card('NO.910004')])).rejects.toMatchObject({code:'CARD_IDENTITY_CONFLICT'});
  expect((await command(db=>readCards(db,{stayId:next.stay}))).cards).toEqual([]);
 });
});

async function rawDevice(f:Awaited<ReturnType<typeof fixture>>,chipSerial:string,printed:string|null=null){
 const id=randomUUID();await handle.db.insertInto('key_card').values({id,room_stay_id:f.stay,room_id:f.room,source:'DEVICE',issue_kind:'NEW',chip_serial:chipSerial,printed_card_number:printed,valid:'[2099-06-01T00:00:00Z,2099-06-04T04:00:00Z)',issued_at:now,issued_by:actor}).execute();return id;
}
async function rows(stay:string){return (await readCards(handle.db,{stayId:stay})).cards;}
it('KEY-02 duplicate canonical numbers in one batch roll back the entire registration',async()=>{
 const f=await fixture(false,'PERSON','MANUAL');await expect(record(f,[card('910005'),card('NO.910005')])).rejects.toMatchObject({code:'CARD_IDENTITY_CONFLICT'});expect(await rows(f.stay)).toEqual([]);
});
it('KEY-02 same-room repeated physical card is not counted as an extra card',async()=>{
 const f=await fixture(false,'PERSON','MANUAL');await record(f,[card('910006')]);const r=await current(f.id);
 await expect(command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,cards:[card('NO.910006','COPY')],occurrence},later))).rejects.toMatchObject({code:'CARD_IDENTITY_CONFLICT'});expect(await rows(f.stay)).toHaveLength(1);
});
it('KEY-02 LOST remains reserved across rooms; return permits reuse without rewriting the old issuance',async()=>{
 const a=await fixture(false,'PERSON','MANUAL'),b=await fixture(false,'PERSON','MANUAL');await record(a,[card('910007')]);const issued=(await rows(a.stay))[0]!;
 await command(db=>mutateCard(db,issued.id,actor,'LOST',{expectedVersion:issued.version,reason:'合成遗失',occurrence},later));
 await expect(record(b,[card('910007')])).rejects.toMatchObject({code:'CARD_IDENTITY_CONFLICT'});
 const lost=(await rows(a.stay))[0]!;await command(db=>mutateCard(db,lost.id,actor,'RETURN',{expectedVersion:lost.version,confirmedReturned:true,occurrence},later));await record(b,[card('910007','COPY')]);
 expect((await rows(a.stay))[0]).toMatchObject({...issued,version:issued.version+2,state:'RETURNED'});expect((await rows(b.stay))[0]).toMatchObject({printedCardNumber:'NO.910007',state:'ISSUED',issueKind:'COPY'});
});
it('KEY-02 printed and chip identifiers never cross-compare, while same-kind chip duplicates are rejected',async()=>{
 const a=await fixture(false,'PERSON','MANUAL'),b=await fixture(false,'PERSON','MANUAL');const id=await rawDevice(a,'NO.910008');await record(b,[card('910008')]);
 expect((await rows(a.stay))[0]).toMatchObject({id,chipSerial:'NO.910008',printedCardNumber:null});expect((await rows(b.stay))[0]).toMatchObject({chipSerial:null,printedCardNumber:'NO.910008'});
 await expect(rawDevice(b,'NO.910008')).rejects.toMatchObject({code:'23505',constraint:'key_card_active_chip_identity'});
 await rawDevice(b,'no.910008');await rawDevice(b,'0910008');expect(await rows(b.stay)).toHaveLength(3);
});
it('KEY-02 untyped historical serials remain unchanged and are not silently interpreted as either identifier',async()=>{
 const f=await fixture(false,'PERSON','MANUAL'),id=randomUUID();await handle.db.insertInto('key_card').values({id,room_stay_id:f.stay,room_id:f.room,serial:'NO.910009',source:'MANUAL',issue_kind:'NEW',valid:'[2099-06-01T00:00:00Z,2099-06-04T04:00:00Z)'}).execute();
 expect((await rows(f.stay))[0]).toMatchObject({id,serial:'NO.910009',printedCardNumber:null,chipSerial:null});await record(f,[card('910009')]);
 expect(await rows(f.stay)).toHaveLength(2);expect((await rows(f.stay)).find(c=>c.id===id)?.serial).toBe('NO.910009');
 await expect(command(db=>recordCardPrintedNumber(db,id,actor,{expectedVersion:1,printedCardNumber:'910009',reason:'合成不得猜测历史号'},later))).rejects.toMatchObject({code:'CARD_PRINTED_NUMBER_IMMUTABLE'});
});
it('KEY-02 device printed fill is once-only with CAS and actor event, preserving the chip and original facts',async()=>{
 const f=await fixture(),id=await rawDevice(f,'device-printed-910010');const before=await handle.db.selectFrom('key_card').selectAll().where('id','=',id).executeTakeFirstOrThrow();
 await command(db=>recordCardPrintedNumber(db,id,actor,{expectedVersion:1,printedCardNumber:'910010',reason:'合成核对卡面'},later));
 const after=await handle.db.selectFrom('key_card').selectAll().where('id','=',id).executeTakeFirstOrThrow();expect(after).toMatchObject({...before,printed_card_number:'NO.910010',version:2,updated_at:later});
 const events=await handle.db.selectFrom('key_card_event').selectAll().where('key_card_id','=',id).execute();expect(events).toHaveLength(1);expect(events[0]).toMatchObject({actor_id:actor,type:'PRINTED_NUMBER_RECORDED',details:{printedCardNumber:'NO.910010',reason:protectedStayReasonText}});
 const reasonEventId=(events[0]!.details as {reasonEventId:string}).reasonEventId;const operation=await handle.db.selectFrom('reservation_event').selectAll().where('id','=',reasonEventId).executeTakeFirstOrThrow();expect(operation).toMatchObject({reservation_id:f.id,actor_id:actor,type:'CARD_PRINTED_NUMBER_RECORDED'});expect(reasonServices!.auditReasons.decrypt((operation.details as unknown as {reasonProtected:EncryptedDraftPayload}).reasonProtected,{eventId:operation.id,actorId:actor})).toEqual({reason:'合成核对卡面'});
 await expect(command(db=>recordCardPrintedNumber(db,id,actor,{expectedVersion:1,printedCardNumber:'910011',reason:'合成旧页面'},later))).rejects.toMatchObject({code:'STALE_VERSION'});
 await expect(command(db=>recordCardPrintedNumber(db,id,actor,{expectedVersion:2,printedCardNumber:'910011',reason:'合成禁止改号'},later))).rejects.toMatchObject({code:'CARD_PRINTED_NUMBER_IMMUTABLE'});
});
it('KEY-02 device printed fill conflicting with a LOST card leaves both histories untouched',async()=>{
 const a=await fixture(false,'PERSON','MANUAL'),b=await fixture();await record(a,[card('910012')]);const first=(await rows(a.stay))[0]!;await command(db=>mutateCard(db,first.id,actor,'LOST',{expectedVersion:1,reason:'合成卡未归还',occurrence},later));const id=await rawDevice(b,'chip-910012');
 await expect(command(db=>recordCardPrintedNumber(db,id,actor,{expectedVersion:1,printedCardNumber:'910012',reason:'合成冲突核对'},later))).rejects.toMatchObject({code:'CARD_IDENTITY_CONFLICT'});
 expect((await rows(b.stay))[0]).toMatchObject({version:1,printedCardNumber:null,chipSerial:'chip-910012'});expect(await handle.db.selectFrom('key_card_event').select('id').where('key_card_id','=',id).execute()).toEqual([]);
});
it('KEY-02 concurrent cross-room manual claims produce exactly one identity and issuance',async()=>{
 const a=await fixture(false,'PERSON','MANUAL'),b=await fixture(false,'PERSON','MANUAL');const result=await Promise.allSettled([record(a,[card('910013')]),record(b,[card('NO.910013')])]);
 expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(result.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'CARD_IDENTITY_CONFLICT'}});
 expect(await handle.db.selectFrom('key_card').select('id').where('printed_card_number','=','NO.910013').execute()).toHaveLength(1);
});
it('KEY-02 concurrent direct SQL is also protected without trusting the application identity lock',async()=>{
 const a=await fixture(),b=await fixture();const result=await Promise.allSettled([rawDevice(a,'direct-chip-910014'),rawDevice(b,'direct-chip-910014')]);
 expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(result.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'23505',constraint:'key_card_active_chip_identity'}});
});
it('KEY-02 database guards retain identity, validity and issue history after adding explicit card numbers',async()=>{
 const f=await fixture(),id=await rawDevice(f,'immutable-chip-910015','NO.910015'),other=await fixture();
 const patches=[{chip_serial:'changed'},{chip_serial:null},{printed_card_number:'NO.910016'},{printed_card_number:null},{room_id:other.room,room_stay_id:other.stay},{issue_kind:'COPY' as const},{source:'MANUAL' as const},{valid:'[2099-06-01T00:00:00Z,2099-06-05T04:00:00Z)'},{serial:'invented'},{issued_at:later}];
 for(const patch of patches)await expect(handle.db.updateTable('key_card').set(patch).where('id','=',id).execute()).rejects.toMatchObject({code:'23514'});
 await expect(sql`delete from key_card where id=${id}`.execute(handle.db)).rejects.toMatchObject({code:'23514'});
 expect((await rows(f.stay))[0]).toMatchObject({printedCardNumber:'NO.910015',chipSerial:'immutable-chip-910015',issueKind:'NEW',state:'ISSUED'});
});
