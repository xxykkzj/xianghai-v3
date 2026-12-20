import { describe, expect, it } from 'vitest';
import * as c from '../src/index.js';
import { ProtectedTeamRosterImportPayloadSchema } from '../src/server.js';
const id='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
const during={from:'2099-06-01',to:'2099-06-04'};
const legacy={source:'TEAM',mode:'ROOM_BLOCK',during,contact:null,referrer:null,remarks:'',members:[]};
describe('TEAM-01 TEAM-02 TEAM-04 TEAM-07 TEAM-08 contracts',()=>{
 it('TEAM-01 old team drafts default metadata to null without changing mode',()=>{
  expect(c.ReservationDraftInputSchema.parse(legacy)).toMatchObject({team:null,mode:'ROOM_BLOCK'});
  expect(c.ReservationDraftInputSchema.parse({...legacy,team:{name:'合成课程',categoryId:id}})).toHaveProperty('team.name','合成课程');
 });
 it('TEAM-07 categories use safe names and administrator-only capability',()=>{
  expect(c.CreateTeamCategorySchema.safeParse({name:'合成课程'}).success).toBe(true);
  expect(c.CreateTeamCategorySchema.safeParse({name:'13000000000'}).success).toBe(false);
  expect(c.capabilitiesForRoles(['ADMIN'])).toContain('team.categories.manage');
  expect(c.capabilitiesForRoles(['FRONT_DESK'])).not.toContain('team.categories.manage');
 });
 it('TEAM-04 add-only never accepts an existing stayId or person assignment',()=>{
  const row={clientId:id,roomId:other,roomVersion:1,mode:'ROOM_BLOCK',allocationMode:'EXCLUSIVE',gender:'MALE',during};
  expect(c.TeamRoomAddSchema.safeParse({expectedVersion:1,placements:[row]}).success).toBe(true);
  expect(c.TeamRoomAddSchema.safeParse({expectedVersion:1,placements:[{...row,stayId:id}]}).success).toBe(false);
  expect(c.TeamRoomAddSchema.safeParse({expectedVersion:1,placements:[]}).success).toBe(false);
 });
 it('TEAM-05 removal requires an explicit kind, reason and observed versions',()=>{
  const input={expectedVersion:1,expectedStayVersion:2,kind:'UNUSED',reason:'合成未用',occurrence:{kind:'NOW'}};
  expect(c.TeamRoomRemoveSchema.safeParse(input).success).toBe(true);
  expect(c.TeamRoomRemoveSchema.safeParse({...input,reason:''}).success).toBe(false);
  expect(c.TeamRoomRemoveSchema.safeParse({...input,kind:'AUTO'}).success).toBe(false);
 });
 it('TEAM-02 preview errors locate rows without accepting arbitrary source fields',()=>{
  const error={rowNumber:2,column:'身份证号',code:'IDENTITY_INVALID',message:'请核对证件格式。',relatedRowNumbers:[],relatedMemberIds:[]};
  expect(c.TeamRosterImportErrorSchema.parse(error)).toEqual(error);
  expect(c.TeamRosterImportErrorSchema.safeParse({...error,raw:'合成原始值'}).success).toBe(false);
  expect(c.TeamRosterImportRowSchema.safeParse({memberId:id,rowNumber:2,name:'合成客',gender:'MALE',phone:null,document:{protected:true,type:'CN_ID',masked:'110101199001010011'}}).success).toBe(false);
 });
 it('TEAM-08 grouped recommendations require explicit male/female rooms or selected people',()=>{
  const group={clientId:id,gender:'FEMALE',roomCount:6,preferredRoomTypeId:null,preferredTags:[]};
  expect(c.TeamRoomRecommendationSchema.safeParse({expectedVersion:1,during,groups:[group]}).success).toBe(true);
  expect(c.TeamRoomRecommendationSchema.safeParse({expectedVersion:1,during,groups:[{...group,memberIds:[id]}]}).success).toBe(false);
  expect(c.TeamAllocationRecommendationSchema.safeParse({expectedVersion:1,strategy:'RECOMMENDED',memberIds:[id],during,preferredRoomTypeId:null,preferredTags:[],splitByGender:true}).success).toBe(true);
 });
});

it('TEAM-02 error and warning messages cannot carry complete identity or phone input', () => {
 const error = {rowNumber:2,column:'身份证号',code:'IDENTITY_INVALID',message:'请核对证件。',relatedRowNumbers:[],relatedMemberIds:[]};
 const warning = {rowNumber:2,memberId:id,kind:'POSSIBLE_DUPLICATE',message:'请核对同名成员。',reservationId:null,reservationReference:null,during:null,matchIds:[]};
 for (const source of ['110101199001010015', '13000000000']) {
  expect(c.TeamRosterImportErrorSchema.safeParse({...error,message:`原始内容：${source}`}).success).toBe(false);
  expect(c.TeamRosterImportWarningSchema.safeParse({...warning,message:`原始内容：${source}`}).success).toBe(false);
 }
});
it('TEAM-02 TEAM-08 preview enforces physical row identity, gender totals and imported state', () => {
 const row = {memberId:id,rowNumber:2,name:'合成客',gender:'MALE',phone:null,document:{protected:false,type:null,masked:null}};
 const preview = {batchId:other,version:1,state:'PREVIEW',draftId:other,draftVersion:1,expiresAt:'2099-06-02T00:00:00Z',counts:{totalRows:1,validRows:1,errorRows:0,male:1,female:0,unknownGender:0},rows:[row],errors:[],warnings:[],canCommit:true};
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse(preview).success).toBe(true);
 const formula = {rowNumber:2,column:'身份证号',code:'FORMULA_NOT_ALLOWED',message:'公式不能导入。',relatedRowNumbers:[],relatedMemberIds:[]};
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,rows:[],counts:{totalRows:0,validRows:0,errorRows:0,male:0,female:0,unknownGender:0},errors:[formula],canCommit:false}).success).toBe(true);
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,state:'IMPORTED'}).success).toBe(false);
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,counts:{...preview.counts,male:0,female:1}}).success).toBe(false);
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,rows:[row,row],counts:{totalRows:2,validRows:2,errorRows:0,male:2,female:0,unknownGender:0}}).success).toBe(false);
 const invalid = {rowNumber:2,column:'姓名',code:'NAME_INVALID',message:'请补充姓名。',relatedRowNumbers:[],relatedMemberIds:[]};
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,canCommit:false,errors:[invalid]}).success).toBe(false);
});

it('TEAM-02 TEAM-07 operation receipts retain category and protected import results alongside M3 health', () => {
 const category={category:{id,name:'合成课程',version:1,archived:false}};
 expect(c.OperationReceiptSchema.parse({state:'COMPLETED',status:201,body:category})).toHaveProperty('body',category);
 const imported={batchId:other,importedMemberIds:[id],draft:{id:other,version:2,reservationId:null,reservationVersion:null,payload:{...legacy,team:null,members:[{id,personId:null,name:'合成客',gender:'MALE',phone:null,document:{protected:true,type:'CN_ID',masked:'110101********0015'}}]}}};
 const receipt=c.OperationReceiptSchema.parse({state:'COMPLETED',status:200,body:imported});
 expect(receipt).toHaveProperty('body',imported);
 expect(JSON.stringify(receipt)).not.toContain('110101199001010015');
 const health={operations:{
  backup:{lastSucceededAt:null,lastAttemptAt:null,lastState:null,due:true},
  restore:{lastSucceededAt:null,lastAttemptAt:null,lastState:null,due:true},
  alerts:['BACKUP_MISSING','RESTORE_MISSING'],automaticDeletionEnabled:false,recoveryRequired:false,
 },outbox:[],stayRules:{unresolvedFailures:0,latestFailureAt:null}};
 expect(c.operationsHealthSchema.parse(health)).toHaveProperty('stayRules.unresolvedFailures',0);
 expect(c.operationsHealthSchema.safeParse({outbox:health.outbox,stayRules:health.stayRules}).success).toBe(false);
});

it('TEAM-02 TEAM-08 2000 distinct cell errors plus four distinct file errors remain bounded and visible', () => {
 const rows=Array.from({length:500},(_,i)=>({memberId:`00000000-0000-4000-8000-${String(i+100).padStart(12,'0')}`,rowNumber:i+2,name:'',gender:null,phone:null,document:{protected:false,type:null,masked:null}}));
 const cells=rows.flatMap(row=>['姓名','性别','身份证号','联系电话'].map(column=>({rowNumber:row.rowNumber,column,code:'CELL_TYPE_INVALID',message:'请按文本填写。',relatedRowNumbers:[],relatedMemberIds:[]})));
 const files=['TEAM_ROSTER_LIMIT','IMPORT_STALE','IMPORT_EXPIRED','RESERVATION_STATE_CONFLICT'].map(code=>({rowNumber:0,column:'文件',code,message:'请核对导入状态。',relatedRowNumbers:[],relatedMemberIds:[]}));
 const preview={batchId:other,version:1,state:'PREVIEW',draftId:other,draftVersion:1,expiresAt:'2099-06-02T00:00:00Z',rows,errors:[...cells,...files],warnings:[],canCommit:false,counts:{totalRows:500,validRows:0,errorRows:500,male:0,female:0,unknownGender:500}};
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse(preview).success).toBe(true);
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,errors:[...cells,...files,{...files[0],code:'EXTRA_FILE_ERROR'}]}).success).toBe(false);
 expect(c.TeamRosterImportErrorsSchema.safeParse([...cells,{...cells[0],rowNumber:9999}]).success).toBe(false);
 expect(c.TeamRosterImportErrorsSchema.safeParse([{...files[0],column:'姓名'}]).success).toBe(false);
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,errors:[...cells,files[0],files[0]]}).success).toBe(false);
 expect(c.TeamRosterImportPreviewResponseSchema.safeParse({...preview,errors:[...cells,cells[0]]}).success).toBe(false);
 const storedRows=rows.map(row=>({...row,document:null}));
 expect(ProtectedTeamRosterImportPayloadSchema.safeParse({rows:storedRows,errors:[...cells,files[0]]}).success).toBe(true);
 expect(ProtectedTeamRosterImportPayloadSchema.safeParse({rows:storedRows,errors:[...cells,...files.slice(0,2)]}).success).toBe(false);
});
