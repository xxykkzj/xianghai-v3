import { checkInStays } from '../stay-operations.js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { insertManualCards, mutateCard, readCards, recordManualCards } from '../stay-cards.js';
import { handle, actor, now, later, command, fixture, current, checkin, checkout } from './stay-test-fixtures.js';
const occurrence={kind:'NOW' as const};
let nextPrinted=920000;
const card=(printedCardNumber=String(++nextPrinted),issueKind:'NEW'|'COPY'='NEW')=>({printedCardNumber,issueKind,validFrom:'2099-06-01T00:00:00Z',validUntil:'2099-06-04T04:00:00Z',confirmedPrepared:true as const,replacesCardId:null});
async function withExpiry(value: string | null, run: () => Promise<void>) {
 const old = await handle.db.selectFrom('stay_settings').select('card_expiry_local_time').where('singleton', '=', true).executeTakeFirstOrThrow();
 try {
  await handle.db.updateTable('stay_settings').set({ card_expiry_local_time: value }).where('singleton', '=', true).execute();
  await run();
 } finally {
  await handle.db.updateTable('stay_settings').set(old).where('singleton', '=', true).execute();
 }
}

describe('KEY-02 KEY-03 KEY-09 manual individual card facts',()=>{
 it('KEY-03 KEY-06 未配置时按实际期限登记并入住，补设截止时间不改变原卡', async () => {
  await withExpiry(null, async () => {
   const f = await fixture(false, 'PERSON', 'MANUAL');
   await command(db => recordManualCards(db, f.id, f.stay, actor, {
    expectedVersion: 1, expectedStayVersion: 1,
    cards: [{ ...card(), validUntil: '2099-06-04T20:30:00+08:00' }], occurrence,
   }, now));
   await checkin(f);
   expect((await current(f.id)).stays[0]!.status).toBe('IN_HOUSE');
   const cards = (await readCards(handle.db, { stayId: f.stay })).cards;
   expect(cards).toMatchObject([{ validUntil: '2099-06-04T12:30:00.000Z' }]);
   await handle.db.updateTable('stay_settings').set({ card_expiry_local_time: '12:00:00' }).where('singleton', '=', true).execute();
   expect((await readCards(handle.db, { stayId: f.stay })).cards).toEqual(cards);
  });
 });
 it('KEY-02 KEY-07 one row per card records actual first COPY and later NEW without ending old cards',async()=>{const f=await fixture(false,'PERSON','MANUAL');await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card('910001','COPY')],occurrence},now));
  expect((await readCards(handle.db,{stayId:f.stay})).cards).toMatchObject([{issueKind:'COPY',printedCardNumber:'NO.910001'}]);
  const r=await current(f.id);await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:r.version,expectedStayVersion:r.stays[0]!.version,cards:[card(),card(undefined,'COPY')],occurrence},now));const cards=(await readCards(handle.db,{stayId:f.stay})).cards;expect(cards).toHaveLength(3);expect(cards.map(c=>c.issueKind).sort()).toEqual(['COPY','COPY','NEW']);expect(cards.every(c=>c.state==='ISSUED')).toBe(true);});
 it('KEY-09 old binding survives checkout and each returned card removes only its pending entry',async()=>{const f=await fixture(false,'PERSON','MANUAL');await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card(),card(undefined,'COPY')],occurrence},now));await checkin(f);await checkout(f);const before=(await readCards(handle.db,{stayId:f.stay,pendingReturn:true})).cards;expect(before).toHaveLength(2);await command(db=>mutateCard(db,before[0]!.id,actor,'RETURN',{expectedVersion:before[0]!.version,occurrence,confirmedReturned:true},later));const after=(await readCards(handle.db,{stayId:f.stay,pendingReturn:true})).cards;expect(after).toHaveLength(1);expect(after[0]!.id).toBe(before[1]!.id);expect(after[0]).toMatchObject({stayId:f.stay,roomId:f.room});});
 it('KEY-03 LOST remains unresolved until explicit manual return or void and preserves the issue time',async()=>{const f=await fixture(false,'PERSON','MANUAL');await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card()],occurrence},now));const before=(await readCards(handle.db,{stayId:f.stay})).cards[0]!;await command(db=>mutateCard(db,before.id,actor,'LOST',{expectedVersion:before.version,occurrence,reason:'合成报告遗失'},later));await expect(checkin(f)).rejects.toMatchObject({code:'CARD_NOT_READY'});const lost=(await readCards(handle.db,{stayId:f.stay})).cards[0]!;expect(lost.state).toBe('LOST');await command(db=>mutateCard(db,lost.id,actor,'VOID',{expectedVersion:lost.version,occurrence,reason:'合成已线下注销',confirmedVoided:true},later));expect((await readCards(handle.db,{stayId:f.stay})).cards[0]!.state).toBe('REVOKED');});
 it('KEY-03 direct helper cannot register on a closed stay',async()=>{const f=await fixture();await checkin(f);await checkout(f);const stay=await handle.db.selectFrom('room_stay').selectAll().where('id','=',f.stay).executeTakeFirstOrThrow();await expect(command(db=>insertManualCards(db,stay,actor,[card()],later))).rejects.toMatchObject({code:'STAY_STATE_CONFLICT'});});
 it('KEY-06 超过截止时间 1 毫秒拒绝，等价时区的截止时刻均可登记并入住', async () => {
  await withExpiry('12:00:00', async () => {
   for (const validUntil of ['2099-06-04T12:00:00+08:00', '2099-06-04T04:00:00Z']) {
    const f = await fixture(false, 'PERSON', 'MANUAL');
    const register = (until: string) => command(db => recordManualCards(db, f.id, f.stay, actor, {
     expectedVersion: 1, expectedStayVersion: 1, cards: [{ ...card(), validUntil: until }], occurrence,
    }, now));
    if (validUntil.endsWith('Z')) {
     await expect(register('2099-06-04T12:00:00.001+08:00')).rejects.toMatchObject({
      code: 'CARD_VALIDITY_INVALID', details: { maxValidUntil: '2099-06-04T04:00:00.000Z' },
     });
     expect((await readCards(handle.db, { stayId: f.stay })).cards).toEqual([]);
    }
    await register(validUntil);
    expect((await readCards(handle.db, { stayId: f.stay })).cards).toMatchObject([{ validUntil: '2099-06-04T04:00:00.000Z' }]);
    await checkin(f);
    expect((await current(f.id)).stays[0]!.status).toBe('IN_HOUSE');
   }
  });
 });
 it('KEY-03 card backfill cannot reverse the already recorded state timeline',async()=>{
  const f=await fixture(false,'PERSON','MANUAL');await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card()],occurrence},now));
  const original=(await readCards(handle.db,{stayId:f.stay})).cards[0]!;
  await command(db=>mutateCard(db,original.id,actor,'LOST',{expectedVersion:original.version,occurrence,reason:'合成第三日报失'},new Date('2099-06-03T02:00:00Z')));
  const lost=(await readCards(handle.db,{stayId:f.stay})).cards[0]!;
  await expect(command(db=>mutateCard(db,lost.id,actor,'RETURN',{expectedVersion:lost.version,confirmedReturned:true,occurrence:{kind:'BACKFILL',occurredAt:'2099-06-02T02:00:00Z',reason:'合成反序补登'}},new Date('2099-06-03T03:00:00Z')))).rejects.toMatchObject({code:'STAY_OCCURRENCE_INVALID'});
  expect((await readCards(handle.db,{stayId:f.stay})).cards[0]!.state).toBe('LOST');
 });

});

describe('STAY-06 KEY-03 historical card evidence',()=>{
 it('STAY-01 a real issued and later returned card can prove historical checkin without reissuing it',async()=>{
  const f=await fixture(false,'PERSON','MANUAL');await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card()],occurrence},now));const original=(await readCards(handle.db,{stayId:f.stay})).cards[0]!;
  await command(db=>mutateCard(db,original.id,actor,'RETURN',{expectedVersion:original.version,occurrence,confirmedReturned:true},new Date('2099-06-02T05:00:00Z')));
  const r=await current(f.id),body={expectedVersion:r.version,selections:[{scope:'ROOM' as const,stayId:f.stay,expectedStayVersion:r.stays[0]!.version}],occurrence:{kind:'BACKFILL' as const,occurredAt:'2099-06-01T04:00:00Z',reason:'合成已有发收卡证据的入住补登'}};
  await command(db=>checkInStays(db,f.id,actor,body,new Date('2099-06-03T05:00:00Z')));expect((await current(f.id)).stays[0]!.actualCheckInAt).toBe('2099-06-01T04:00:00.000Z');expect((await readCards(handle.db,{stayId:f.stay})).cards[0]!.state).toBe('RETURNED');
 });
 for(const at of ['2099-06-01T02:00:00Z','2099-06-02T06:00:00Z'])it(`STAY-01 historical checkin ${at} cannot precede issue or follow return`,async()=>{
  const f=await fixture(false,'PERSON','MANUAL');await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card()],occurrence},now));const original=(await readCards(handle.db,{stayId:f.stay})).cards[0]!;await command(db=>mutateCard(db,original.id,actor,'RETURN',{expectedVersion:original.version,occurrence,confirmedReturned:true},new Date('2099-06-02T05:00:00Z')));const r=await current(f.id);
  await expect(command(db=>checkInStays(db,f.id,actor,{expectedVersion:r.version,selections:[{scope:'ROOM',stayId:f.stay,expectedStayVersion:r.stays[0]!.version}],occurrence:{kind:'BACKFILL',occurredAt:at,reason:'合成没有有效房卡的补登'}},new Date('2099-06-03T05:00:00Z')))).rejects.toMatchObject({code:'CARD_NOT_READY'});
 });
});

it('KEY-07 another reservation actually using the same room still permits a real first NEW card',async()=>{
 const f=await fixture(false,'PERSON','MANUAL');
 await command(async db=>{
  const id=randomUUID(),stay=randomUUID(),person=randomUUID(),member=randomUUID(),occupant=randomUUID(),during='[2099-06-01,2099-06-04)';
  await db.insertInto('person').values({id:person,name:'合成同房在住客',gender:'MALE'}).execute();
  await db.insertInto('reservation').values({id,reference:id,source:'FRONT_DESK',mode:'PERSON',during,created_by:actor}).execute();
  await db.insertInto('reservation_member').values({id:member,reservation_id:id,person_id:person,name_snapshot:'合成同房在住客',gender_snapshot:'MALE',during}).execute();
  await db.insertInto('room_stay').values({id:stay,reservation_id:id,room_id:f.room,during,exclusive:false,gender_key:'MALE',status:'IN_HOUSE',actual_check_in_at:now}).execute();
  await db.insertInto('room_stay_occupant').values({id:occupant,reservation_id:id,room_stay_id:stay,room_id:f.room,member_id:member,person_id:person,bed_id:f.beds[2]!,during,actual_check_in_at:now}).execute();
  await db.insertInto('bed_hold').values({id:randomUUID(),room_stay_id:stay,room_id:f.room,bed_id:f.beds[2]!,occupant_id:occupant,during,active:true}).execute();
  await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
 });
 await command(db=>recordManualCards(db,f.id,f.stay,actor,{expectedVersion:1,expectedStayVersion:1,cards:[card()],occurrence},later));
 expect((await readCards(handle.db,{stayId:f.stay})).cards).toHaveLength(1);
 expect((await readCards(handle.db,{stayId:f.stay})).cards[0]).toMatchObject({issueKind:'NEW',state:'ISSUED'});
});
