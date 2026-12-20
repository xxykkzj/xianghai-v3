import { z } from 'zod';
import * as reports from './reports.js';
function jsonSchema(schema:z.ZodType){const document=z.toJSONSchema(schema,{target:'draft-2020-12'});delete document.$schema;return document;}
const ref=(name:string)=>({$ref:`#/components/schemas/${name}`});
const response=(name:string,description:string)=>({description,content:{'application/json':{schema:ref(name)}}});
const errors=Object.fromEntries(['400','401','403','404','409','410','413','500'].map(status=>[status,response('ApiError',status==='410'?'导出快照已过期，请重新生成；原键不延长有效期。':'固定中文错误及请求编号；不返回住客个人信息。')]));
const security=[{SessionCookie:[],CsrfCookie:[]}];
const id={name:'key',in:'path',required:true,schema:{type:'string',format:'uuid'}};
const query=(name:string,schema:object,required=false)=>({name,in:'query',required,schema});
const date={type:'string',format:'date'};
const uuid={type:'string',format:'uuid'};
const read=(operationId:string,output:string,capability='reports.read',parameters:object[]=[])=>({operationId,tags:['RPT-01','RPT-02','RPT-04','PPL-04'],'x-audience':'WEB','x-capability':capability,'x-allowed-roles':['ADMIN','FRONT_DESK'],security,parameters,responses:{'200':response(output,'同一数据库快照的指标与安全追溯明细；未知为null、保留已知小计及原因。'),...errors}});
export const reportPaths={
 '/api/reports/dashboard':{get:{...read('readDashboardReport','DashboardReportResponse','reports.read',[query('date',date),query('buildingId',uuid)]),description:'省略date为北京今天；当日实际asOf、历史日末、未来有效计划。当日另列PEOPLE_PENDING_ARRIVAL待到（计划今天入住尚未入住）与PEOPLE_PENDING_DEPARTURE应离未离（计划今天离店尚未退房），按客档去重，按房管理和无登记保留未登记及原因；每项可追溯明细。两项只在当日展示，历史和未来维持既有口径。今晚/未来7天明确计划预测，未来每日保留独立明细。维修与其他停用分别列示。入住率以物理在住房数/客房数，零分母为null。'}},
 '/api/reports/usage':{get:{...read('readUsageReport','UsageReportResponse','reports.read',[query('from',date,true),query('to',date,true),query('groupBy',jsonSchema(reports.ReportGroupBySchema),true),query('buildingId',uuid),query('source',{type:'string',enum:['DINGTALK','FRONT_DESK','WALK_IN','TEAM']}),query('teamCategoryId',uuid)]),description:'有限[from,to)，最多366天；实际人次按personId+订单去重，person-night/room-night按北京日期与客档/物理房去重。未使用不计、未退实际截至今天、零晚保留人次但不造晚数。同一去重住宿夜跨来源/类别时归共用组，不以UUID选择来源；各分组只引用全局明细键且组总和可对账。'}},
 '/api/reports/operations/{key}':{get:{...read('readReportExportReceipt','ReportOperationReceipt','reports.export',[id]),description:'仅本员工原UUID安全回执，重新核验当前权限；不暴露保存的报告快照。NOT_FOUND不证明写入尚未发生。'}},
 '/api/reports/exports':{post:{...read('createReportExport','ReportExportResponse','reports.export'),parameters:[{$ref:'#/components/parameters/Origin'},{$ref:'#/components/parameters/CsrfToken'},{$ref:'#/components/parameters/UuidIdempotencyKey'}],requestBody:{required:true,content:{'application/json':{schema:ref('ReportExportInput')}}},responses:{'201':response('ReportExportResponse','已保存同actor/原UUID报告快照并记录审计，24小时过期；同键重放不变更快照。'),...errors},description:'前台与管理员均可导出安全统计及UUID/订单号/房号，无住客姓名、电话或证件。完整客档和含个人信息的导出仍需PPL-04独立授权；当前接口不提供这些字段。'}},
 '/api/reports/exports/{key}/file':{get:{...read('downloadReportExport','ReportExportResponse','reports.export',[id]),responses:{'200':{description:'真实XLSX；未登记写中文及原因，文本单元格不执行公式。每次下载重新鉴权、actor隔离并记审计。',content:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':{schema:{type:'string',format:'binary'}}}},...errors}}},
};
export const reportSchemas=Object.fromEntries(Object.entries(reports).flatMap(([name,value])=>name.endsWith('Schema')&&value instanceof z.ZodType?[[name.slice(0,-6),jsonSchema(value)]]:[]));
