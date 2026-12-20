import { prepareStayReasons, stayReasonDetails } from './stay-reasons.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import { StaySettingsResponseSchema, type UpdateStaySettingsSchema } from '@hms/contracts';
import { asJson, requireVersion } from './inventory-common.js';
import { type ReservationDatabase, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
export async function readStaySettings(db:ReservationDatabase){const row=await db.selectFrom('stay_settings').selectAll().where('singleton','=',true).executeTakeFirstOrThrow();return StaySettingsResponseSchema.parse({settings:{version:row.version,noShowEnabled:row.no_show_enabled,noShowLocalTime:row.no_show_local_time.slice(0,5),overdueAutoCheckoutEnabled:row.overdue_auto_checkout_enabled,cardExpiryLocalTime:row.card_expiry_local_time?.slice(0,5)??null}});}
export async function updateStaySettings(db:ReservationTransaction,actor:string,input:z.infer<typeof UpdateStaySettingsSchema>):Promise<ReservationChange>{
 const row=await db.selectFrom('stay_settings').selectAll().where('singleton','=',true).forUpdate().executeTakeFirstOrThrow();requireVersion(row.version,input.expectedVersion);
 const protectedReason=prepareStayReasons(db,actor,input)!;
 await db.updateTable('stay_settings').set({version:sql<number>`version+1`,no_show_enabled:input.noShowEnabled,no_show_local_time:input.noShowLocalTime,overdue_auto_checkout_enabled:input.overdueAutoCheckoutEnabled,card_expiry_local_time:input.cardExpiryLocalTime,updated_by:actor,updated_at:new Date()}).where('singleton','=',true).execute();
 return {status:200,body:asJson(await readStaySettings(db)),entityType:'stay_settings',entityId:'00000000-0000-4000-8000-000000000003',protectedReason,auditEventId:protectedReason.eventId,audit:{...stayReasonDetails(db,actor),noShowEnabled:input.noShowEnabled,noShowLocalTime:input.noShowLocalTime,overdueAutoCheckoutEnabled:input.overdueAutoCheckoutEnabled,cardExpiryLocalTime:input.cardExpiryLocalTime},notify:false};
}
export { stayWorklist } from './stay-worklist.js';
