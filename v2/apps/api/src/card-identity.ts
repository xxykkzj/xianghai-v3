import { prepareStayReasons, stayReasonDetails } from './stay-reasons.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { RecordCardPrintedNumberSchema, type RecordCardPrintedNumberInput } from '@hms/contracts';
import { normalizeChipSerial, normalizePrintedCardNumber } from '@hms/domain';
import { ApiFailure } from './errors.js';
import { requireVersion } from './inventory-common.js';
import type { ReservationChange, ReservationDatabase, ReservationTransaction } from './reservation-common.js';
import { finishStayOperation, lockStayContext } from './stay-common.js';
export function printedCardNumber(input:string){try{return normalizePrintedCardNumber(input);}catch{throw new ApiFailure(400,'VALIDATION_ERROR');}}
/** Call after sorted room locks, before identity lookups/writes; never acquire other rooms afterwards. */
export async function lockCardIdentities(db:ReservationTransaction,input:{printedCardNumbers?:readonly string[];chipSerials?:readonly string[]}){
 const identities=[...(input.printedCardNumbers??[]).map(value=>`PRINTED:${printedCardNumber(value)}`),...(input.chipSerials??[]).map(value=>`CHIP:${normalizeChipSerial(value)}`)];
 for(const identity of [...new Set(identities)].sort())await sql`select pg_advisory_xact_lock(hashtextextended(${`key-card:${identity}`},0))`.execute(db);
}
export async function requireCardIdentityAvailable(db:ReservationDatabase,input:{printedCardNumber?:string;chipSerial?:string;excludeCardId?:string}){
 const printed=input.printedCardNumber===undefined?undefined:printedCardNumber(input.printedCardNumber),chip=input.chipSerial===undefined?undefined:normalizeChipSerial(input.chipSerial);
 if(printed===undefined&&chip===undefined)return;
 let query=db.selectFrom('key_card').select(['id','room_id','room_stay_id','state']).where('state','in',['ISSUED','LOST']).where(eb=>eb.or([...(printed===undefined?[]:[eb('printed_card_number','=',printed)]),...(chip===undefined?[]:[eb('chip_serial','=',chip)])]));
 if(input.excludeCardId)query=query.where('id','!=',input.excludeCardId);
 const conflict=await query.orderBy('id').executeTakeFirst();
 if(conflict) {
   const room = await db.selectFrom('room').select('number').where('id', '=', conflict.room_id).executeTakeFirstOrThrow();
   throw new ApiFailure(409,'CARD_IDENTITY_CONFLICT',{cardId:conflict.id,roomId:conflict.room_id,roomNumber:room.number,stayId:conflict.room_stay_id,state:conflict.state});
 }
 if (printed === undefined) return;
 // 分次收回没有逐卡对应关系，收齐前仍需保留所有已登记卡号。
 const batch = await db.selectFrom('card_batch_number as n').innerJoin('card_batch as b', 'n.batch_id', 'b.id')
   .select('b.id').where('n.printed_number', '=', printed).whereRef('b.returned_count', '<', 'b.card_count')
   .orderBy('b.id').executeTakeFirst();
 if (!batch) return;
 const rooms = await db.selectFrom('card_batch_room as l').innerJoin('room as r', 'l.room_id', 'r.id')
   .select(['r.id as roomId', 'r.number as roomNumber']).where('l.batch_id', '=', batch.id)
   .where('l.removed_at', 'is', null).orderBy('r.id').execute();
 throw new ApiFailure(409, 'CARD_IDENTITY_CONFLICT', { batchId: batch.id, rooms });
}
export function rethrowCardIdentityConflict(error:unknown):never{
 if(typeof error==='object'&&error!==null&&'code'in error&&error.code==='23505'&&'constraint'in error&&['key_card_active_printed_identity','key_card_active_chip_identity'].includes(String(error.constraint)))throw new ApiFailure(409,'CARD_IDENTITY_CONFLICT');
 throw error;
}
export async function recordCardPrintedNumber(db:ReservationTransaction,cardId:string,actor:string,input:RecordCardPrintedNumberInput,now=new Date()):Promise<ReservationChange>{
 const parsed=RecordCardPrintedNumberSchema.safeParse(input);if(!parsed.success)throw new ApiFailure(400,'VALIDATION_ERROR');
 const before=await db.selectFrom('key_card as c').innerJoin('room_stay as s','s.id','c.room_stay_id').innerJoin('reservation as r','r.id','s.reservation_id').select(['r.id as reservation_id','r.version']).where('c.id','=',cardId).executeTakeFirst();
 if(!before)throw new ApiFailure(404,'NOT_FOUND');await lockStayContext(db,before.reservation_id,before.version);
 const card=await db.selectFrom('key_card').selectAll().where('id','=',cardId).forUpdate().executeTakeFirstOrThrow();requireVersion(card.version,input.expectedVersion);
 if(card.source!=='DEVICE'||card.printed_card_number!==null)throw new ApiFailure(409,'CARD_PRINTED_NUMBER_IMMUTABLE');
 prepareStayReasons(db,actor,parsed.data);
 const number=parsed.data.printedCardNumber;
 await lockCardIdentities(db,{printedCardNumbers:[number]});await requireCardIdentityAvailable(db,{printedCardNumber:number,excludeCardId:card.id});
 try{await db.updateTable('key_card').set({printed_card_number:number,version:sql<number>`version+1`,updated_at:now}).where('id','=',card.id).execute();}catch(error){rethrowCardIdentityConflict(error);}
 await db.insertInto('key_card_event').values({id:randomUUID(),key_card_id:card.id,type:'PRINTED_NUMBER_RECORDED',actor_id:actor,occurred_at:now,details:{printedCardNumber:number,...stayReasonDetails(db,actor)}}).execute();
 const result=await finishStayOperation(db,before.reservation_id,'CARD_PRINTED_NUMBER_RECORDED',actor,now,[card.room_stay_id],[],[],parsed.data.reason);
 return {...result,audit:{cardId:card.id,printedCardNumber:number,previousPrintedCardNumber:null,...stayReasonDetails(db,actor)},notify:false};
}
