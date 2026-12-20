import { RoomCheckoutDeskSelectionsSchema } from './room-checkout.js';
import { CardRiskConfirmationSchema } from './card-risk.js';
import { z } from 'zod';
import { DateRangeSchema, IdSchema, VersionSchema } from './inventory.js';
import { AllocationRecommendationSchema, DraftResponseSchema, DraftMemberViewSchema, PersonGenderSchema, ReservationSchema, RoomBlockPlacementSchema, UpdateReservationSchema } from './reservations.js';
import { OccurrenceSchema } from './stay-facts.js';
import { TeamTextSchema } from './team-facts.js';
export * from './team-facts.js';
const uniqueIds=(ids:readonly string[])=>new Set(ids).size===ids.length;
export const UpdateTeamRosterSchema=UpdateReservationSchema;
export const NewRoomBlockPlacementSchema=RoomBlockPlacementSchema.omit({stayId:true});
export const TeamRoomAddSchema=z.strictObject({cardRiskConfirmation:CardRiskConfirmationSchema.optional(),expectedVersion:VersionSchema,placements:z.array(NewRoomBlockPlacementSchema).min(1).max(500).refine(rows=>uniqueIds(rows.map(row=>row.clientId)),'新增房间行编号不能重复。')});
export const TeamRoomAddResponseSchema=z.strictObject({reservation:ReservationSchema,addedStayIds:z.array(IdSchema).min(1).max(500).refine(uniqueIds)});
export const TeamRoomRemoveSchema=z.strictObject({deviceCheckouts:RoomCheckoutDeskSelectionsSchema.optional(),expectedVersion:VersionSchema,expectedStayVersion:VersionSchema,kind:z.enum(['UNUSED','CHECKOUT']),reason:TeamTextSchema.min(1),occurrence:OccurrenceSchema}).refine(input=>input.kind==='CHECKOUT'||!input.deviceCheckouts?.length,{message:'未使用撤回不能派发整房退房。',path:['deviceCheckouts']});
export const TeamAllocationRecommendationSchema=AllocationRecommendationSchema.safeExtend({splitByGender:z.literal(true)}).refine(input=>uniqueIds(input.memberIds),'本批成员编号不能重复。');
export const TeamRoomRecommendationSchema=z.strictObject({expectedVersion:VersionSchema,during:DateRangeSchema,groups:z.array(z.strictObject({clientId:IdSchema,gender:PersonGenderSchema,roomCount:z.number().int().min(1).max(500),preferredRoomTypeId:IdSchema.nullable(),preferredTags:z.array(TeamTextSchema.min(1).max(30)).max(20)})).min(1).max(100).refine(groups=>uniqueIds(groups.map(group=>group.clientId))&&groups.reduce((sum,g)=>sum+g.roomCount,0)<=500,'建议分组编号不能重复，合计不能超过500间房。')});
export const TeamRosterImportColumnSchema=z.enum(['姓名','性别','身份证号','联系电话','文件']);
export const TeamRosterImportErrorSchema=z.strictObject({rowNumber:z.number().int().min(0).max(1048576),column:TeamRosterImportColumnSchema,code:z.string().regex(/^[A-Z][A-Z_]{1,63}$/),message:TeamTextSchema.min(1),relatedRowNumbers:z.array(z.number().int().min(2).max(1048576)).max(500),relatedMemberIds:z.array(IdSchema).max(500)});
function boundedImportErrors(fileLimit:number){
 return z.array(TeamRosterImportErrorSchema).max(2000+fileLimit).refine(errors=>{
  const cells=errors.filter(error=>error.rowNumber!==0),files=errors.filter(error=>error.rowNumber===0);
  return cells.length<=2000&&new Set(cells.map(error=>`${error.rowNumber}:${error.column}`)).size===cells.length
   &&files.length<=fileLimit&&files.every(error=>error.column==='文件')&&new Set(files.map(error=>error.code)).size===files.length;
 },'每个单元格只返回一条错误，文件状态错误不得重复或超过上限。');
}
export const TeamRosterImportErrorsSchema=boundedImportErrors(4);
export const TeamRosterImportStoredErrorsSchema=boundedImportErrors(1);
export const TeamRosterImportRowSchema=DraftMemberViewSchema.omit({id:true,personId:true}).extend({memberId:IdSchema,rowNumber:z.number().int().min(2).max(1048576)});
export const TeamRosterImportWarningSchema=z.strictObject({rowNumber:z.number().int().min(2).max(1048576),memberId:IdSchema,kind:z.enum(['ROSTER_OVERLAP','POSSIBLE_DUPLICATE','BLACKLIST_EXACT','BLACKLIST_POSSIBLE','GENDER_MISSING']),message:TeamTextSchema.min(1),reservationId:IdSchema.nullable(),reservationReference:z.string().max(100).nullable(),during:DateRangeSchema.nullable(),matchIds:z.array(IdSchema).max(100)});
export const TeamRosterImportCountsSchema=z.strictObject({totalRows:z.number().int().min(0).max(500),validRows:z.number().int().min(0).max(500),errorRows:z.number().int().min(0).max(500),male:z.number().int().min(0).max(500),female:z.number().int().min(0).max(500),unknownGender:z.number().int().min(0).max(500)}).refine(v=>v.validRows+v.errorRows===v.totalRows&&v.male+v.female+v.unknownGender===v.totalRows,'导入行数与性别汇总必须守恒。');
export const TeamRosterImportPreviewSchema=z.strictObject({draftId:IdSchema,expectedDraftVersion:VersionSchema,filename:z.string().min(1).max(200),contentBase64:z.string().min(4).max(4*Math.ceil(2*1024*1024/3))});
export const TeamRosterImportPreviewResponseSchema=z.strictObject({batchId:IdSchema,version:VersionSchema,state:z.enum(['PREVIEW','IMPORTED']),draftId:IdSchema,draftVersion:VersionSchema,expiresAt:z.iso.datetime({offset:true}),counts:TeamRosterImportCountsSchema,rows:z.array(TeamRosterImportRowSchema).max(500),errors:TeamRosterImportErrorsSchema,warnings:z.array(TeamRosterImportWarningSchema).max(2000),canCommit:z.boolean()}).refine(v=>{
 const rowNumbers=new Set(v.rows.map(row=>row.rowNumber));
 const errorRows=new Set(v.errors.filter(error=>rowNumbers.has(error.rowNumber)).map(error=>error.rowNumber));
 return v.rows.length===v.counts.totalRows&&rowNumbers.size===v.rows.length&&uniqueIds(v.rows.map(row=>row.memberId))
  &&v.rows.filter(row=>row.gender==='MALE').length===v.counts.male
  &&v.rows.filter(row=>row.gender==='FEMALE').length===v.counts.female
  &&v.rows.filter(row=>row.gender===null).length===v.counts.unknownGender
  &&errorRows.size===v.counts.errorRows
  &&(v.rows.length===0||v.errors.every(error=>error.rowNumber===0||rowNumbers.has(error.rowNumber)))
  &&(!v.canCommit||(v.state==='PREVIEW'&&v.errors.length===0&&v.counts.errorRows===0&&v.counts.totalRows>0));
},'导入预览的行号、人数或可提交状态不一致。');
export const TeamRosterImportCommitSchema=z.strictObject({expectedBatchVersion:VersionSchema,expectedDraftVersion:VersionSchema});
export const TeamRosterImportCommitResponseSchema=z.strictObject({batchId:IdSchema,importedMemberIds:z.array(IdSchema).min(1).max(500).refine(uniqueIds),draft:DraftResponseSchema.shape.draft});
export type NewRoomBlockPlacement=z.infer<typeof NewRoomBlockPlacementSchema>;
export type TeamRoomAdd=z.infer<typeof TeamRoomAddSchema>;
export type TeamRoomRemove=z.infer<typeof TeamRoomRemoveSchema>;
export type TeamAllocationRecommendation=z.infer<typeof TeamAllocationRecommendationSchema>;
export type TeamRoomRecommendation=z.infer<typeof TeamRoomRecommendationSchema>;
export type TeamRosterImportRow=z.infer<typeof TeamRosterImportRowSchema>;
export type TeamRosterImportError=z.infer<typeof TeamRosterImportErrorSchema>;
export type TeamRosterImportWarning=z.infer<typeof TeamRosterImportWarningSchema>;
export type TeamRosterImportCounts=z.infer<typeof TeamRosterImportCountsSchema>;
export type TeamRosterImportPreviewResponse=z.infer<typeof TeamRosterImportPreviewResponseSchema>;
export type TeamRosterImportCommitResponse=z.infer<typeof TeamRosterImportCommitResponseSchema>;
