import { randomUUID } from 'node:crypto';
import type { Selectable } from 'kysely';
import type { TeamCategoryTable } from '@hms/db';
import type { ReservationDatabase, ReservationTransaction, ReservationChange } from './reservation-common.js';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion } from './inventory-common.js';
export function teamCategoryView(row:Selectable<TeamCategoryTable>){return {id:row.id,name:row.name,version:row.version,archived:row.archived_at!==null};}
export async function teamCategories(db:ReservationDatabase){const rows=await db.selectFrom('team_category').selectAll().orderBy('created_at').orderBy('id').execute();return {categories:rows.map(teamCategoryView)};}
export async function saveTeamCategory(db:ReservationTransaction,input:{name:string;expectedVersion?:number},id?:string):Promise<ReservationChange>{
 const old=id?await db.selectFrom('team_category').selectAll().where('id','=',id).forUpdate().executeTakeFirst():undefined;
 if(id&&!old)throw new ApiFailure(404,'NOT_FOUND');
 if(old){requireVersion(old.version,input.expectedVersion!);if(old.archived_at)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'已归档类别不能改名，请新建类别。'});}
 const duplicate=await db.selectFrom('team_category').select('id').where('name','=',input.name).where('archived_at','is',null).executeTakeFirst();
 if(duplicate&&duplicate.id!==id)throw new ApiFailure(409,'VALIDATION_ERROR',{fields:[{field:'name',message:'已有同名有效团队类别，请使用不同名称。'}]});
 const row=old?await db.updateTable('team_category').set({name:input.name,version:old.version+1,updated_at:new Date()}).where('id','=',old.id).returningAll().executeTakeFirstOrThrow():await db.insertInto('team_category').values({id:randomUUID(),name:input.name}).returningAll().executeTakeFirstOrThrow();
 return {status:old?200:201,body:asJson({category:teamCategoryView(row)}),entityType:'team_category',entityId:row.id,audit:{version:row.version,name:row.name},notify:false};
}
export async function archiveTeamCategory(db:ReservationTransaction,id:string,expectedVersion:number):Promise<ReservationChange>{
 const old=await db.selectFrom('team_category').selectAll().where('id','=',id).forUpdate().executeTakeFirst();if(!old)throw new ApiFailure(404,'NOT_FOUND');requireVersion(old.version,expectedVersion);
 if(old.archived_at)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'该团队类别已经归档。'});
 const row=await db.updateTable('team_category').set({archived_at:new Date(),updated_at:new Date(),version:old.version+1}).where('id','=',id).returningAll().executeTakeFirstOrThrow();
 return {status:200,body:asJson({category:teamCategoryView(row)}),entityType:'team_category',entityId:id,audit:{version:row.version,archived:true},notify:false};
}
export async function teamMetadata(db:ReservationDatabase,reservationId:string){const row=await db.selectFrom('team').selectAll().where('reservation_id','=',reservationId).executeTakeFirst();return row?{id:row.id,name:row.name,categoryId:row.category_id,categoryNameSnapshot:row.category_name_snapshot}:null;}
/** A team is attached to one reservation. Category catalogue edits never rewrite this snapshot. */
export async function saveTeamMetadata(db:ReservationTransaction,reservationId:string,source:string,input:{name:string;categoryId:string}|null){
 const old=await db.selectFrom('team').selectAll().where('reservation_id','=',reservationId).forUpdate().executeTakeFirst();
 if(!input){if(old)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'已有团队资料不能清空，请保留团队名称和类别。'});return;}
 if(source!=='TEAM')throw new ApiFailure(400,'VALIDATION_ERROR',{reason:'团队资料只用于团队来源订单。'});
 let snapshot=old?.category_name_snapshot;
 if(!old||old.category_id!==input.categoryId){const category=await db.selectFrom('team_category').selectAll().where('id','=',input.categoryId).forShare().executeTakeFirst();if(!category||category.archived_at!==null)throw new ApiFailure(409,'RESERVATION_STATE_CONFLICT',{reason:'所选团队类别已归档或不存在，请重新选择。'});snapshot=category.name;}
 if(old){if(old.name!==input.name||old.category_id!==input.categoryId)await db.updateTable('team').set({name:input.name,category_id:input.categoryId,category_name_snapshot:snapshot!,version:old.version+1,updated_at:new Date()}).where('id','=',old.id).execute();}
 else await db.insertInto('team').values({id:randomUUID(),reservation_id:reservationId,name:input.name,category_id:input.categoryId,category_name_snapshot:snapshot!}).execute();
}
