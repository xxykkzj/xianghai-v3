import type { JsonValue } from '@hms/db';
import { IdSchema } from '@hms/contracts';
import { containsKnownIdentityText } from '@hms/domain';
import type { ReservationDatabase } from './reservation-common.js';
import type { Runtime } from './runtime.js';
import { knownIdentityNumbers } from './reservation-personal-text.js';
import { ApiFailure } from './errors.js';
type JsonObject=Record<string,JsonValue>;
const object=(value:JsonValue|undefined):value is JsonObject=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const placeholder='该字段含证件信息，已隐藏。';
function project(row:JsonObject,numbers:readonly string[]):JsonObject{
 const protect=(value:JsonValue|undefined,fallback:JsonValue=placeholder)=>typeof value==='string'&&containsKnownIdentityText(value,numbers)?fallback:value;
 const result={...row};
 for(const field of ['remarks','referrer'] as const)if(field in row)result[field]=protect(row[field],field==='referrer'?null:placeholder)!;
 if(object(row['contact'])&&'name' in row['contact'])result['contact']={...row['contact'],name:protect(row['contact']['name'])!};
 if(object(row['team'])&&'name' in row['team'])result['team']={...row['team'],name:protect(row['team']['name'])!};
 if(Array.isArray(row['members']))result['members']=row['members'].map(member=>object(member)&&'name' in member?{...member,name:protect(member['name'])!}:member);
 return result;
}
export async function safeReservationPersonalView(db:ReservationDatabase,runtime:Runtime,body:JsonValue):Promise<JsonValue>{
 if(!object(body))return body;
 const single=object(body['reservation']),list=Array.isArray(body['reservations']);
 if(!single&&!list)return body;
 const rows=single?[body['reservation'] as JsonObject]:(body['reservations'] as JsonValue[]);
 if(!rows.length)return body;
 if(rows.some(row=>!object(row)||!IdSchema.safeParse(row['id']).success))throw new ApiFailure(503,'PERSONAL_DATA_UNAVAILABLE');
 const objects=rows as JsonObject[],ids=[...new Set(objects.map(row=>row['id'] as string))];
 // Removed or document-less historical snapshots still link an order to a current protected identity.
 const members=await db.selectFrom('reservation_member').select(['reservation_id','person_id']).where('reservation_id','in',ids).execute();
 const byReservation=new Map(ids.map(id=>[id,new Set<string>()]));
 for(const member of members)byReservation.get(member.reservation_id)!.add(member.person_id);
 for(const row of objects)if(Array.isArray(row['members']))for(const member of row['members'])if(object(member)&&IdSchema.safeParse(member['personId']).success)byReservation.get(row['id'] as string)!.add(member['personId'] as string);
 const personIds=[...new Set([...byReservation.values()].flatMap(people=>[...people]))];
 const identities=personIds.length?await db.selectFrom('person_identity').select(['person_id','doc_type','number_encrypted']).where('person_id','in',personIds).execute():[];
 const numbers=knownIdentityNumbers(runtime,identities),byPerson=new Map(identities.map((identity,index)=>[identity.person_id,numbers[index]!]));
 const projected=objects.map(row=>project(row,[...byReservation.get(row['id'] as string)!].flatMap(id=>byPerson.has(id)?[byPerson.get(id)!]:[])));
 return single?{...body,reservation:projected[0]!}:{...body,reservations:projected};
}
