import { syntheticLabel } from '../../../../test/fixtures/synthetic-label.js';
import { integrationPersonalDataConfig } from './personal-data-test-config.js';
import { withStayReasonContext } from '../stay-reasons.js';
import { personalDataServices } from '../personal-data.js';
import { randomUUID } from 'node:crypto';
import { afterAll, inject, expect } from 'vitest';
import { sql } from 'kysely';
import { createDatabase } from '@hms/db';
import { checkInStays, checkOutStays } from '../stay-operations.js';
import { reservationView } from '../reservation-read.js';
import type { ReservationTransaction } from '../reservation-common.js';
export const handle=createDatabase(inject('databaseUrl'));afterAll(()=>handle.destroy());
export const reasonServices=personalDataServices(integrationPersonalDataConfig());
export const actor='00000000-0000-4000-8000-000000000001';
export const now=new Date('2099-06-01T03:00:00Z'), later=new Date('2099-06-01T05:00:00Z');
export async function command<T>(perform:(db:ReservationTransaction)=>Promise<T>,database:Pick<typeof handle,'db'>=handle){return database.db.transaction().execute(async db=>{const result=await withStayReasonContext(db,actor,reasonServices,{},()=>perform(db));
 const bad=await sql<{kind:string;id:string}>`select 'bed' kind,h.id from bed_hold h join room_stay s on s.id=h.room_stay_id where h.active and not s.active union all select 'occupant' kind,o.id from room_stay_occupant o join room_stay s on s.id=o.room_stay_id where o.active and not s.active union all select 'person' kind,h.id from person_hold h join room_stay_occupant o on o.id=h.occupant_id where h.active and not o.active`.execute(db);expect(bad.rows).toEqual([]);
 await sql`set constraints all immediate`.execute(db);return result;});}
export async function fixture(exclusive=false,mode:'PERSON'|'ROOM_BLOCK'='PERSON',keyMode:'NONE'|'MANUAL'='NONE',planned='[2099-06-01,2099-06-04)',database:Pick<typeof handle,'db'>=handle){
 return command(async db=>{
  const id=randomUUID(),building=randomUUID(),floor=randomUUID(),room=randomUUID(),stay=randomUUID(),type=randomUUID(),during=planned;
  await db.insertInto('building').values({id:building,name:syntheticLabel(building),key_mode:keyMode}).execute();
  await db.insertInto('floor').values({id:floor,building_id:building,name:syntheticLabel(floor)}).execute();
  await db.insertInto('room_type').values({id:type,name:syntheticLabel(type),default_bed_count:3,gender_policy:'ANY'}).execute();
  await db.insertInto('room').values({id:room,building_id:building,floor_id:floor,room_type_id:type,number:'合成住宿操作',kind:'GUEST'}).execute();
  const beds=[randomUUID(),randomUUID(),randomUUID()];await db.insertInto('bed').values(beds.map((id,i)=>({id,room_id:room,label:`合成床${i}`}))).execute();
  await db.insertInto('reservation').values({id,reference:id,source:'FRONT_DESK',mode,during,created_by:actor}).execute();
  await db.insertInto('room_stay').values({id:stay,reservation_id:id,room_id:room,during,exclusive:exclusive||mode==='ROOM_BLOCK',gender_key:'MALE'}).execute();
  const occupants:{id:string;member:string;person:string;bed:string}[]=[];
  if(mode==='PERSON')for(let i=0;i<2;i++){
   const person=randomUUID(),member=randomUUID(),occupant=randomUUID();
   await db.insertInto('person').values({id:person,name:`合成操作客${i}`,gender:'MALE'}).execute();
   await db.insertInto('reservation_member').values({id:member,reservation_id:id,person_id:person,name_snapshot:`合成操作客${i}`,gender_snapshot:'MALE',during}).execute();
   await db.insertInto('room_stay_occupant').values({id:occupant,room_stay_id:stay,reservation_id:id,member_id:member,person_id:person,room_id:room,bed_id:beds[i]!,during}).execute();
   await db.insertInto('person_hold').values({id:randomUUID(),occupant_id:occupant,person_id:person,during,active:true}).execute();
   occupants.push({id:occupant,member,person,bed:beds[i]!});
  }
  await db.insertInto('bed_hold').values((exclusive||mode==='ROOM_BLOCK'?beds:beds.slice(0,2)).map((bed,i)=>({id:randomUUID(),room_stay_id:stay,room_id:room,bed_id:bed,occupant_id:exclusive||mode==='ROOM_BLOCK'?null:occupants[i]!.id,during,active:true}))).execute();
  return {id,building,room,stay,beds,occupants};
 },database);
}
export const occurrence={kind:'NOW' as const};
export async function current(id:string){return (await reservationView(handle.db,id)).reservation;}
export async function checkin(f:Awaited<ReturnType<typeof fixture>>,ids?:string[]){const r=await current(f.id);return command(db=>checkInStays(db,f.id,actor,{expectedVersion:r.version,selections:[{stayId:f.stay,expectedStayVersion:r.stays[0]!.version,...(ids?{scope:'PEOPLE' as const,occupantIds:ids}:{scope:'ROOM' as const})}],occurrence},now));}
export async function checkout(f:Awaited<ReturnType<typeof fixture>>,ids?:string[],capacityDisposition?:'KEEP'|'RELEASE'){
 const r=await current(f.id);const common={stayId:f.stay,expectedStayVersion:r.stays[0]!.version,returnCardIds:[]};
 const selection=ids?{...common,scope:'PEOPLE' as const,occupantIds:ids,...(capacityDisposition?{capacityDisposition}:{})}:{...common,scope:'ROOM' as const,capacityDisposition:'RELEASE' as const};
 return command(db=>checkOutStays(db,f.id,actor,{expectedVersion:r.version,selections:[selection],occurrence},later));
}
