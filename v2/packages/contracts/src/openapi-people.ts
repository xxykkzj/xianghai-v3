import { z } from 'zod';
import * as people from './people.js';
import * as blacklists from './blacklists.js';
import * as stayHistory from './stay-history.js';
const ref=(name:string)=>({$ref:`#/components/schemas/${name}`});
const response=(name:string,description:string)=>({description,content:{'application/json':{schema:ref(name)}}});
const errors=Object.fromEntries(['400','401','403','404','409','410','413','500','503'].map(status=>[status,response('ApiError','结构化中文错误和请求编号；不包含原始证件、密钥或请求正文。')]));
const security=[{SessionCookie:[],CsrfCookie:[]}];
const path=(name:string)=>({name,in:'path',required:true,schema:{type:'string',format:'uuid'}});
const query=(name:string,type='string',format?:string)=>({name,in:'query',required:false,schema:{type,...(format?{format}:{})}});
const read=(operationId:string,output:string,capability:string,parameters:object[]=[])=>({operationId,tags:['IDC-02','IDC-03','IDC-04','IDC-05','PPL-01','PPL-02','PPL-03','PPL-04'],'x-audience':'WEB','x-capability':capability,'x-allowed-roles':['people.read','people.manage'].includes(capability)?['ADMIN','FRONT_DESK']:['ADMIN'],security,parameters,responses:{'200':response(output,'当前授权资料，证件默认仅含打码内容。'),...errors}});
const write=(operationId:string,input:string,output:string,capability:string,status='200',parameters:object[]=[])=>({...read(operationId,output,capability,parameters),parameters:[...parameters,{$ref:'#/components/parameters/Origin'},{$ref:'#/components/parameters/CsrfToken'},{$ref:'#/components/parameters/UuidIdempotencyKey'}],requestBody:{required:true,content:{'application/json':{schema:ref(input)}}},responses:{[status]:response(output,'保存且记录审计；幂等回执仅存安全元数据。'),...errors}});
const binary={description:'授权下载真实 Excel，文本不能执行公式。',content:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':{schema:{type:'string',format:'binary'}}}};
export const peoplePaths={
 '/api/people':{get:read('listPeople','PeopleResponse','people.read',[query('after','string','uuid'),query('archived','boolean')]),post:{...write('createPerson','CreatePerson','PersonWriteResponse','people.manage','201'),description:'仅可靠证件HMAC相同才复用既有客档；不会覆盖已有资料。同名同电话仅提示，停用客档请恢复原记录。'}},
 '/api/people/search':{post:{...write('searchPeople','PeopleSearch','PeopleResponse','people.read'),description:'姓名/电话/可靠证件查询仅放请求正文，不能进入URL；鉴权与CSRF后只记有无查询及数量，不持久化查询正文或结果回执。'}},
 '/api/people/stay-history/search':{post:{
  ...write('searchStayHistory','StayHistorySearch','StayHistoryResponse','people.read'),
  tags:['LED-05'],
  description:'同时要求 people.read 和 reservations.read，台账读取沿用 reservations.read。关键词和游标仅放请求正文。',
  responses:{'200':response('StayHistoryResponse','实际入住和领卡历史，含打码身份、匹配候选、分组计数和游标。'),...errors},
 }},
 '/api/people/{id}':{get:read('readPerson','PersonResponse','people.read',[path('id')]),put:{...write('updatePerson','UpdatePerson','PersonWriteResponse','people.manage','200',[path('id')]),description:'乐观版本校验；KEEP/SET/CLEAR明确证件动作。更新当前客档，不改历史订单快照；客档版本改变会要求重新核对黑名单放行。'}},
 '/api/people/{id}/archive':{post:write('archivePerson','ArchivePerson','PersonWriteResponse','people.manage','200',[path('id')])},
 '/api/people/{id}/restore':{post:write('restorePerson','ArchivePerson','PersonWriteResponse','people.manage','200',[path('id')])},
 '/api/people/{id}/visits':{get:{...read('readPersonVisits','PersonVisitsResponse','people.read',[path('id'),query('after','string','uuid')]),description:'每页最多50条历史名单关联；保留当时姓名电话打码证件、实际到离时间和零晚事实，当前客档变更不覆盖。'}},
 '/api/people/{id}/identity':{post:{...write('viewPersonIdentity','PersonIdentityInput','PersonIdentityResponse','people.identity.read','200',[path('id')]),description:'仅当前管理员，填写理由且每次查看均记审计；完整号码不写幂等回执，不缓存。'}},
 '/api/people/operations/{key}':{get:read('readPeopleReceipt','PeopleOperationReceipt','people.read',[path('key')])},
 '/api/people/exports':{post:{...write('createPersonalExport','PersonalExportInput','PersonalExportResponse','people.export','201'),description:'最多500客档，按当前管理员与操作UUID绑定加密快照，导出权限独立于安全统计；按设置1至168小时过期，默认24小时。完整证件额外需要people.identity.read。'}},
 '/api/people/exports/{key}/file':{get:{...read('downloadPersonalExport','PersonalExportResponse','people.export',[path('key')]),responses:{'200':binary,...errors},description:'仅原操作员工，下载前再次核验当前权限与有效期，每次记审计；导出基于原加密快照，不重新选取当前客档。'}},
 '/api/people/settings':{get:read('readPeopleSettings','PeopleSettingsResponse','people.settings.manage'),put:write('updatePeopleSettings','PeopleSettingsInput','PeopleSettingsWriteResponse','people.settings.manage')},
 '/api/people/identity-rotation':{post:{...write('rotatePeopleIdentities','IdentityRotationInput','IdentityRotationResponse','people.settings.manage'),description:'管理员按person UUID游标、每批最多100条轮换当前客档证件（含停用客档），保留HMAC及历史。使用服务器已有版本配置，不接收密钥；其他历史密文仍需要保留旧密钥，保存期限确认前不自动清除。'}},
 '/api/blacklist-entries':{get:read('listBlacklistEntries','BlacklistEntriesResponse','blacklist.manage',[{name:'active',in:'query',required:false,schema:{type:'string',enum:['true','false','all']}},query('after','string','uuid')]),post:write('createBlacklistEntry','CreateBlacklistEntry','BlacklistMutationResponse','blacklist.manage','201')},
 '/api/blacklist-entries/search':{post:{...write('searchBlacklistEntries','BlacklistListQuery','BlacklistEntriesResponse','blacklist.manage'),description:'查询正文不进入URL或幂等回执，结果仅打码。'}},
 '/api/blacklist-entries/{id}':{get:read('readBlacklistEntry','BlacklistEntryResponse','blacklist.manage',[path('id')]),put:write('updateBlacklistEntry','UpdateBlacklistEntry','BlacklistMutationResponse','blacklist.manage','200',[path('id')])},
 '/api/blacklist-operations/{key}':{get:read('readBlacklistReceipt','BlacklistOperationReceipt','blacklist.manage',[path('key')])},
 '/api/blacklist-template.xlsx':{get:{...read('downloadBlacklistTemplate','BlacklistEntryResponse','blacklist.manage'),responses:{'200':binary,...errors}}},
 '/api/blacklist-imports/{id}':{get:read('readBlacklistImport','BlacklistImportResponse','blacklist.manage',[path('id')]),put:{...write('previewBlacklistImport','UploadBlacklistImport','BlacklistImportMutationResponse','blacklist.manage','200',[path('id')]),description:'仅Excel最多500行，拒绝公式、非法证件和超限ZIP。原文件不保存，解析内容独立加密，预览打码；失败逐行定位，稳定UUID找回安全结果。'}},
 '/api/blacklist-imports/{id}/commit':{post:write('commitBlacklistImport','CommitBlacklistImport','BlacklistImportMutationResponse','blacklist.manage','200',[path('id')])},
};
export const peopleSchemas=Object.fromEntries(Object.entries({...people,...blacklists,...stayHistory}).flatMap(([name,value])=>{if(!name.endsWith('Schema')||!(value instanceof z.ZodType))return [];const schema=z.toJSONSchema(value,{target:'draft-2020-12'});delete schema.$schema;return [[name.slice(0,-6),schema]];}));
