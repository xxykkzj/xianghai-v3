import * as ledger from './ledger.js';
import * as ledgerImport from './ledger-import.js';
import { accountPaths, accountSchemas } from './openapi-accounts.js';
import { UatPasswordConfigSchema, UatPasswordLoginSchema } from './uat-password.js';
import { peoplePaths, peopleSchemas } from './openapi-people.js';
import { devicePaths, deviceSchemas } from './openapi-devices.js';
import { reportPaths, reportSchemas } from './openapi-reports.js';
import { dingTalkPaths, dingTalkSchemas } from './openapi-dingtalk.js';
import * as housekeeping from './housekeeping.js';
import * as mini from './mini.js';
import * as teams from './teams.js';
import { OperationReceiptSchema } from './receipts.js';
import * as stays from './stays.js';
import * as stayFacts from './stay-facts.js';
import * as reservations from './reservations.js';
import * as inventory from './inventory.js';
import { z } from 'zod';
import {
  apiErrorSchema, auditPageSchema, healthResponseSchema, logoutResponseSchema,
  operationsHealthSchema, sessionSchema, staffAccessSchema, staffListSchema, staffRoleMutationSchema,
} from './index.js';

function jsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'output') {
  const document = z.toJSONSchema(schema, { target: 'draft-2020-12', io });
  delete document.$schema;
  return document;
}
const schemaReference = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const response = (name: string, description: string) => ({ description, content: { 'application/json': { schema: schemaReference(name) } } });
const protectedSecurity = [{ SessionCookie: [], CsrfCookie: [] }];
const errors = {
  '400': response('ApiError', '字段、幂等键或游标不符合要求。'),
  '401': response('ApiError', '未登录或服务器会话已失效。'),
  '403': response('ApiError', '当前岗位无权操作、账号已停用或 CSRF 校验未通过。'),
  '404': response('ApiError', '指定记录不存在。'),
  '409': response('ApiError', '幂等内容冲突、对象版本陈旧、有效住宿冲突或导入已失效；details 含具名行错误或冲突订单。'),
  '413': response('ApiError', '请求正文超过3 MiB上限。'),
  '500': response('ApiError', '服务端未能完成请求；按请求编号核对结果。'),
};
const writeParameters = [
  { $ref: '#/components/parameters/Origin' },
  { $ref: '#/components/parameters/CsrfToken' },
  { $ref: '#/components/parameters/IdempotencyKey' },
];
const uuidParameter = (name: string) => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });

const dateQuery = { name: 'date', in: 'query', required: false, description: '北京业务日期；省略时为今天。', schema: jsonSchema(inventory.BusinessDateSchema) };
function inventoryRead(operationId: string, capability: string, schema: string, parameters: object[] = []) {
  return { operationId, tags: ['INV-01', 'INV-04', 'INV-05', 'IAM-02'], 'x-capability': capability,
    security: protectedSecurity, parameters, responses: { '200': response(schema, '授权范围内的房源资料。'), ...errors } };
}
function inventoryWrite(operationId: string, capability: string, input: string, output: string, status = '200', parameters: object[] = []) {
  return { operationId, tags: ['INV-01', 'INV-02', 'INV-03', 'IAM-02'], 'x-capability': capability,
    security: protectedSecurity, parameters: [...parameters, ...writeParameters],
    requestBody: { required: true, content: { 'application/json': { schema: schemaReference(input) } } },
    responses: { [status]: response(output, '已保存并记录审计；同键重放返回原结果。'), ...errors } };
}
const summary = 'rooms.summary.read';
const manage = 'inventory.manage';
const closures = 'rooms.closure.manage';
const pathId = [uuidParameter('id')];
const roomOptions = inventoryRead('listRoomOptions', summary, 'RoomOptionsResponse', [
  { ...dateQuery, required: true, description: '北京业务日期，房态包含次日预留。' },
]);
const inventoryPaths = {
  '/api/buildings': { get: inventoryRead('listBuildings', summary, 'BuildingsResponse'), post: inventoryWrite('createBuilding', manage, 'CreateBuilding', 'BuildingResponse', '201') },
  '/api/buildings/{id}': { put: inventoryWrite('updateBuilding', manage, 'UpdateBuilding', 'BuildingResponse', '200', pathId) },
  '/api/buildings/{id}/floors': { get: inventoryRead('listFloors', summary, 'FloorsResponse', pathId) },
  '/api/buildings/{id}/archive': { post: inventoryWrite('archiveBuilding', manage, 'Archive', 'BuildingResponse', '200', pathId) },
  '/api/floors': { post: inventoryWrite('createFloor', manage, 'CreateFloor', 'FloorResponse', '201') },
  '/api/floors/{id}': { put: inventoryWrite('updateFloor', manage, 'UpdateFloor', 'FloorResponse', '200', pathId) },
  '/api/floors/{id}/archive': { post: inventoryWrite('archiveFloor', manage, 'Archive', 'FloorResponse', '200', pathId) },
  '/api/floors/{id}/plan': { put: { ...inventoryWrite('uploadFloorPlan', manage, 'UploadPlan', 'FloorResponse', '200', pathId),
    description: 'JSON 正文上限 3 MiB，base64 解码后不超过 2 MiB。支持标准 PNG 颜色/位深与 Adam7 交错，须通过 CRC 和扫描行解压校验；单边不超过8192、总像素不超过16,777,216、解压不超过64 MiB。不接受 URL、SVG 或动画 PNG。' } },
  '/api/floors/{id}/rooms': { get: { ...inventoryRead('readFloorRooms', summary, 'FloorRoomsResponse', [...pathId, dateQuery]), description: '摘要不含住客、订单和门锁代号；query 回显楼层及日期以丢弃过期响应。人数未知返回 null 与原因，totals 保留已知小计。' } },
  '/api/plan-assets/{id}': { get: { operationId: 'readFloorPlan', tags: ['INV-01', 'INV-05', 'IAM-02'], 'x-capability': summary, security: protectedSecurity, parameters: pathId,
    responses: { '200': { description: '经过验证的楼层 PNG 图片。', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } }, ...errors } } },
  '/api/room-options': { get: { ...roomOptions, description: '跨楼选房候选仅供登记提示，保存时重新核对房态。',
    responses: { ...roomOptions.responses, '413': response('ApiError', '房态数据量超过查询上限，未返回部分候选。') } } },
  '/api/room-types': { get: inventoryRead('listRoomTypes', summary, 'RoomTypesResponse'), post: inventoryWrite('createRoomType', manage, 'CreateRoomType', 'RoomTypeResponse', '201') },
  '/api/room-types/{id}': { put: inventoryWrite('updateRoomType', manage, 'UpdateRoomType', 'RoomTypeResponse', '200', pathId) },
  '/api/room-types/{id}/archive': { post: inventoryWrite('archiveRoomType', manage, 'Archive', 'RoomTypeResponse', '200', pathId) },
  '/api/rooms': { post: inventoryWrite('createRoom', manage, 'CreateRoom', 'RoomResponse', '201') },
  '/api/rooms/{id}': { get: inventoryRead('readRoom', 'rooms.detail.read', 'RoomResponse', [...pathId, dateQuery]), put: inventoryWrite('updateRoom', manage, 'UpdateRoom', 'RoomResponse', '200', pathId) },
  '/api/rooms/{id}/archive': { post: inventoryWrite('archiveRoom', manage, 'Archive', 'RoomResponse', '200', pathId) },
  '/api/rooms/{id}/beds': { put: { ...inventoryWrite('updateBeds', manage, 'UpdateBeds', 'RoomResponse', '200', pathId), description: '已有床位保留 id；新床不传 id。房间 version 控制并发。床位默认为房型数量，后续房型变更不自动重建床位。' } },
  '/api/rooms/{id}/closures/preview': { post: { ...inventoryWrite('previewClosure', closures, 'ClosureInput', 'ClosurePreviewResponse', '200', pathId), description: '预检携带房间 expectedVersion；提交时仍重新检查有效住宿，不能只依赖预检。' } },
  '/api/rooms/{id}/closures': { post: inventoryWrite('createClosure', closures, 'ClosureInput', 'ClosureResponse', '201', pathId) },
  '/api/closures/{id}/cancel': { post: { ...inventoryWrite('cancelClosure', closures, 'CancelClosure', 'ClosureResponse', '200', pathId), description: 'expectedVersion 对应停用记录自身 version；取消保留原因与历史，同时推进 roomVersion。关联维修任务的停用不能经此接口取消，须完成维修。' } },
  '/api/inventory/imports/template': { get: { operationId: 'downloadInventoryTemplate', tags: ['INV-01', 'IAM-02'], 'x-capability': manage, security: protectedSecurity,
    responses: { '200': { description: '一个房间工作表；表头注释说明字段，引用资料须先建立。', content: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: { type: 'string', format: 'binary' } } } }, ...errors } } },
  '/api/inventory/imports/preview': { post: { ...inventoryWrite('previewInventoryImport', manage, 'UploadFile', 'ImportPreviewResponse'), description: '真实 XLSX：不超过 2 MiB、2000 行；拒绝公式、外链与超限 ZIP/XML。返回行列错误、内容哈希与30分钟有效批次。仅新增房间，不覆盖已有房号。' } },
  '/api/inventory/imports/{batchId}/commit': { post: { ...inventoryWrite('commitInventoryImport', manage, 'ImportCommit', 'ImportCommitResponse', '200', [uuidParameter('batchId')]), description: '只允许原预检员工确认；事务内逐对象重新核验引用版本与冲突，全部写入或全部回滚；同键或已导入批次重放不重复建房。' } },
};
const inventorySchemas = {
  Building: jsonSchema(inventory.BuildingSchema), Floor: jsonSchema(inventory.FloorSchema), RoomType: jsonSchema(inventory.RoomTypeSchema),
  RoomSummary: jsonSchema(inventory.RoomSummarySchema), RoomDetail: jsonSchema(inventory.RoomDetailSchema), RoomState: jsonSchema(inventory.RoomStateSchema),
  BuildingResponse: jsonSchema(inventory.BuildingResponseSchema), BuildingsResponse: jsonSchema(inventory.BuildingsResponseSchema),
  FloorResponse: jsonSchema(inventory.FloorResponseSchema), FloorsResponse: jsonSchema(inventory.FloorsResponseSchema),
  RoomTypeResponse: jsonSchema(inventory.RoomTypeResponseSchema), RoomTypesResponse: jsonSchema(inventory.RoomTypesResponseSchema),
  RoomResponse: jsonSchema(inventory.RoomResponseSchema), FloorRoomsResponse: jsonSchema(inventory.FloorRoomsResponseSchema),
  RoomOptionsResponse: jsonSchema(inventory.RoomOptionsResponseSchema),
  CreateBuilding: jsonSchema(inventory.CreateBuildingSchema), UpdateBuilding: jsonSchema(inventory.UpdateBuildingSchema),
  CreateFloor: jsonSchema(inventory.CreateFloorSchema), UpdateFloor: jsonSchema(inventory.UpdateFloorSchema),
  CreateRoomType: jsonSchema(inventory.CreateRoomTypeSchema), UpdateRoomType: jsonSchema(inventory.UpdateRoomTypeSchema),
  CreateRoom: jsonSchema(inventory.CreateRoomSchema), UpdateRoom: jsonSchema(inventory.UpdateRoomSchema), UpdateBeds: jsonSchema(inventory.UpdateBedsSchema),
  Archive: jsonSchema(inventory.ArchiveSchema), UploadPlan: jsonSchema(inventory.UploadPlanSchema), UploadFile: jsonSchema(inventory.UploadFileSchema),
  ClosureInput: jsonSchema(inventory.ClosureInputSchema), ClosureResponse: jsonSchema(inventory.ClosureResponseSchema), CancelClosure: jsonSchema(inventory.CancelClosureSchema),
  ClosurePreviewResponse: jsonSchema(inventory.ClosurePreviewResponseSchema), ConflictDetails: jsonSchema(inventory.ConflictDetailsSchema),
  ImportPreviewResponse: jsonSchema(inventory.ImportPreviewResponseSchema), ImportCommit: jsonSchema(inventory.ImportCommitSchema), ImportCommitResponse: jsonSchema(inventory.ImportCommitResponseSchema), ImportErrors: jsonSchema(inventory.ImportErrorsSchema),
};

const reservationReadCapability = 'reservations.read';
const reservationManageCapability = 'reservations.manage';
function reservationRead(operationId: string, capability: string, schema: string, parameters: object[] = []) {
  return { ...inventoryRead(operationId, capability, schema, parameters), tags: ['RES-01', 'RES-07', 'IDC-04', 'IAM-02'],
    'x-allowed-roles': ['ADMIN', 'FRONT_DESK'], responses: { '200': response(schema, '当前权限范围内的预订资料；证件仅含打码内容。'), ...errors } };
}
function reservationWrite(operationId: string, capability: string, input: string, output: string, status = '200', parameters: object[] = pathId) {
  return { ...inventoryWrite(operationId, capability, input, output, status, parameters), tags: ['RES-01', 'RES-06', 'ALLOC-01', 'IDC-04', 'IAM-02'],
    'x-allowed-roles': ['blacklist.clearance', 'stay.settings.manage', 'team.categories.manage'].includes(capability) ? ['ADMIN'] : ['ADMIN', 'FRONT_DESK'],
    responses: { [status]: response(output, '业务结果与安全幂等回执；不得包含原始证件号。'), ...errors, '503': response('ApiError', '个人信息保护密钥尚未配置，相关写操作不可用。') } };
}
const reservationPaths = {
  '/api/reservation-drafts/{id}': {
    get: { ...reservationRead('readOwnedReservationDraft', reservationManageCapability, 'DraftResponse', pathId), description: '仅当前草稿所有者可读。返回 protected/masked，不返回原始证件；浏览器只持久化草稿 UUID 和操作 UUID。' },
    put: { ...reservationWrite('saveOwnedReservationDraft', reservationManageCapability, 'SaveReservationDraft', 'DraftResponse'), description: '客户端先生成稳定 UUID；expectedVersion=0 首次保存，之后严格核对版本。最多500人，整份明文在服务端以独立AEAD加密，上限2 MiB；KEEP仅保留原草稿同成员的证件，SET重新校验保护，CLEAR明确清空。' },
  },
  '/api/reservations': {
    get: reservationRead('listReservations', reservationReadCapability, 'ReservationsResponse', [{ name: 'after', in: 'query', required: false, schema: { type: 'string', format: 'uuid' } }]),
    post: { ...reservationWrite('createReservation', reservationManageCapability, 'CreateReservation', 'ReservationResponse', '201', []), description: '只引用当前员工的受保护草稿及版本；先建名单，不因缺房、推荐失败或某位黑名单命中而丢失整单。' },
  },
  '/api/reservations/{id}': {
    get: reservationRead('readReservation', reservationReadCapability, 'ReservationResponse', pathId),
    put: { ...reservationWrite('updateReservation', reservationManageCapability, 'UpdateReservation', 'ReservationResponse'), description: '引用服务端生成的改单草稿；expectedVersion必须等于草稿记录的订单快照及当前订单版本。保留成员身份和历史，不允许直接覆盖已入住或未处理房卡的住宿。' },
  },
  '/api/reservations/{id}/draft': { post: { ...reservationWrite('createProtectedEditDraft', reservationManageCapability, 'CreateReservationDraftFromReservation', 'DraftResponse'), description: '服务器复制受保护原文到当前员工拥有的新draftId，记录reservationVersion；前端无需读取或回传原证件。' } },
  '/api/reservations/{id}/allocation/recommend': { post: { ...reservationWrite('recommendAllocation', reservationManageCapability, 'AllocationRecommendation', 'AllocationPreviewResponse'), description: '每人一间、全部住一间、每N人一间或推荐，仅生成可改方案。偏好不是硬限制；失败不删除名单，也不自动保存部分分房。' } },
  '/api/reservations/{id}/allocation/preview': { post: { ...reservationWrite('previewAllocation', reservationManageCapability, 'AllocationPlan', 'AllocationPreviewResponse'), description: 'placements是本订单全部RESERVED段的完整目标方案，省略的原段释放；IN_HOUSE只读保留。逐行有限非空[from,to)，不合并空档。检查容量、性别、日期、停用；只允许ACTIVE订单。ROOM_BLOCK恒包房且声明用途性别，无虚假人员房间关系。' } },
  '/api/reservations/{id}/allocation/commit': { post: { ...reservationWrite('commitAllocation', reservationManageCapability, 'AllocationPlan', 'ReservationResponse'), description: '完整目标方案在同事务释放本单全部原RESERVED并重建；任一原RESERVED未收卡则全部拒绝，IN_HOUSE不释放。在固定行锁顺序内重新检查版本和实际占用，由数据库约束保障并发；包房占全部床，拼房逐人占床，按稳定personId拒绝跨单同期住宿。' } },
  '/api/reservations/{id}/cancel': { post: { ...reservationWrite('cancelReservation', reservationManageCapability, 'CancelReservation', 'ReservationResponse'), description: '仅取消RESERVED段，保留IN_HOUSE及其占用；有在住返回PARTIALLY_CANCELLED。取消事件记录本次候选，房卡守卫仍生效。' } },
  '/api/reservations/{id}/restore': { post: { ...reservationWrite('restoreReservation', reservationManageCapability, 'RestoreReservation', 'ReservationResponse'), description: '仅恢复指定取消事件的候选并重新核对库存；UNUSED、REPLACED、MOVED等独立历史不复活。' } },
  '/api/reservations/{id}/stays/{stayId}/unused': { post: { ...reservationWrite('markStayUnused', reservationManageCapability, 'MarkStayUnused', 'StayOperationResponse', '200', [...pathId, uuidParameter('stayId')]), description: '支持未入住、误登记入住和已退房历史更正；原因必填且房卡须处理。已退更正保留退房时间与已有清扫历史，未实际使用不新增清扫。' } },
  '/api/reservations/{id}/acknowledge-warnings': { post: { ...reservationWrite('acknowledgeRosterWarnings', reservationManageCapability, 'AcknowledgeWarnings', 'ReservationResponse'), description: 'C2团队名单重叠仅提示订单和日期，前台可确认并记审计，不生成person_hold、不要求管理员批准。' } },
  '/api/reservations/{id}/members/{memberId}/blacklist-clearance': { post: { ...reservationWrite('clearMemberBlacklist', 'reservations.manage', 'BlacklistClearance', 'ReservationResponse', '200', [...pathId, uuidParameter('memberId')]), description: '仅姓名疑似命中可由前台填写理由核对；证件或姓名加电话确认命中、混合命中仅管理员。事务重核当前匹配id/版本/种类与客档版本，超过100条禁止部分放行。只放行该成员当前快照，新增匹配或版本变化作废。' } },
  '/api/walk-ins': { post: { ...reservationWrite('createWalkIn', reservationManageCapability, 'WalkIn', 'ReservationResponse', '201', []), description: '引用受保护草稿，将建单、分房、最小入住原子提交；任何失败全部回滚。NONE楼栋可完成，MANUAL/DEVICE未满足房卡条件时拒绝。' } },
  '/api/reservation-operations/{operationId}': { get: { ...reservationRead('readOwnReservationOperation', reservationManageCapability, 'OperationReceipt', [uuidParameter('operationId')]), description: '重新检查当前权限，只查询本员工该操作UUID的安全回执；COMPLETED包含原状态码和打码结果，NOT_FOUND仅表示当前没有回执。绝不返回请求正文或原始证件。' } },
  '/api/reservation-operations/{key}/abandon-card': { post: { ...reservationRead('abandonCardOperation', reservationManageCapability, 'OperationReceipt'),
    parameters: [uuidParameter('key'), ...writeParameters], description: '有回执时返回原结果，否则封存本员工的房卡登记操作编号。' } },
};
const reservationSchemas = {
  SaveReservationDraft: jsonSchema(reservations.SaveReservationDraftSchema), DraftResponse: jsonSchema(reservations.DraftResponseSchema),
  CreateReservationDraftFromReservation: jsonSchema(reservations.CreateReservationDraftFromReservationSchema), CreateReservation: jsonSchema(reservations.CreateReservationSchema), UpdateReservation: jsonSchema(reservations.UpdateReservationSchema),
  ReservationResponse: jsonSchema(reservations.ReservationResponseSchema), ReservationsResponse: jsonSchema(reservations.ReservationsResponseSchema),
  AllocationPlan: jsonSchema(reservations.AllocationPlanSchema), AllocationRecommendation: jsonSchema(reservations.AllocationRecommendationSchema), AllocationPreviewResponse: jsonSchema(reservations.AllocationPreviewResponseSchema), AllocationConflictDetails: jsonSchema(reservations.AllocationConflictDetailsSchema),
  CancelReservation: jsonSchema(reservations.CancelReservationSchema), RestoreReservation: jsonSchema(reservations.RestoreReservationSchema), MarkStayUnused: jsonSchema(reservations.MarkStayUnusedSchema),
  AcknowledgeWarnings: jsonSchema(reservations.AcknowledgeWarningsSchema), BlacklistClearance: jsonSchema(reservations.BlacklistClearanceSchema), WalkIn: jsonSchema(reservations.WalkInSchema), OperationReceipt: jsonSchema(OperationReceiptSchema),
};

const stayPath = [...pathId, uuidParameter('stayId')];
function stayWrite(operationId: string, input: string, output = 'StayOperationResponse', parameters: object[] = stayPath) {
  return { ...reservationWrite(operationId, 'reservations.manage', input, output, '200', parameters), tags: ['STAY-01', 'STAY-02', 'STAY-09', 'KEY-03', 'IAM-02'] };
}
const stayPaths = {
  '/api/reservations/{id}/stays/check-in': { post: { ...stayWrite('checkInStays', 'CheckIn', 'StayOperationResponse', pathId), description: '明确选择住宿段或待到人员；核对真实占用、清扫与人工卡事实，整次请求原子执行。' } },
  '/api/reservations/{id}/stays/check-out': { post: { ...stayWrite('checkOutStays', 'CheckOut', 'StayOperationResponse', pathId), description: '按人仅释放所选人员。包房最后一人须明确KEEP或RELEASE；整房退必RELEASE。普通退房保留未收卡绑定并列待收回；实际离开产生可追溯清扫来源。' } },
  '/api/reservations/{id}/stays/{stayId}/extend/preview': { post: stayWrite('previewStayExtension', 'ExtendStay', 'StayPreviewResponse') },
  '/api/reservations/{id}/stays/{stayId}/extend': { post: { ...stayWrite('extendStay', 'ExtendStay'), description: '只排除当前被修改段的占用，保留本订单其他段；重新核对日期、人员、床位、同性与停用，旧卡列待收回。' } },
  '/api/reservations/{id}/stays/{stayId}/move/preview': { post: stayWrite('previewStayMove', 'MoveStay', 'StayPreviewResponse') },
  '/api/reservations/{id}/stays/{stayId}/move': { post: { ...stayWrite('moveStay', 'MoveStay'), description: '仅迁移所选实际在住人员，ROOM_BLOCK整房移动；原卡须先处理。目标MANUAL卡必须录入真实有效期/卡号/制卡类型并确认；失败原住宿不变，线下卡需核对。' } },
  '/api/reservations/{id}/stays/{stayId}/manual-cards': { post: stayWrite('recordManualCards', 'RecordManualCards') },
  '/api/key-cards': { get: reservationRead('readKeyCards', 'reservations.read', 'KeyCardsResponse', [
    { name: 'reservationId', in: 'query', schema: { type: 'string', format: 'uuid' } },
    { name: 'stayId', in: 'query', schema: { type: 'string', format: 'uuid' } },
    { name: 'pendingReturn', in: 'query', schema: { type: 'boolean' } },
  ]) },
  '/api/key-cards/{cardId}/printed-number': { post: stayWrite('recordCardPrintedNumber', 'RecordCardPrintedNumber', 'StayOperationResponse', [uuidParameter('cardId')]) },
  '/api/key-cards/{cardId}/record-return': { post: stayWrite('recordCardReturn', 'RecordCardReturn', 'StayOperationResponse', [uuidParameter('cardId')]) },
  '/api/key-cards/{cardId}/record-void': { post: stayWrite('recordCardVoid', 'RecordCardVoid', 'StayOperationResponse', [uuidParameter('cardId')]) },
  '/api/key-cards/{cardId}/record-lost': { post: stayWrite('recordCardLost', 'RecordCardLost', 'StayOperationResponse', [uuidParameter('cardId')]) },
  '/api/stay-settings': { get: reservationRead('readStaySettings', 'reservations.read', 'StaySettingsResponse'), put: { ...reservationWrite('updateStaySettings', 'stay.settings.manage', 'UpdateStaySettings', 'StaySettingsResponse', '200', []), description: '管理员设置房卡离店失效时刻（北京时间）。人工卡使用明确录入的有效期；无配置不推定中午截止。' } },
  '/api/stay-worklist': { get: { ...reservationRead('readStayWorklist', 'reservations.read', 'StayWorklistResponse', [
    { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    { name: 'after', in: 'query', schema: { type: 'string', maxLength: 1024 } },
    { name: 'kind', in: 'query', schema: { type: 'string', enum: ['ARRIVAL', 'DEPARTURE', 'OVERDUE', 'PENDING_RETURN'] } },
  ]), description: '先筛选实际待办，再按住宿段、类别、人员稳定分页；PERSON逐人显示受保护历史姓名，按房预约人数未登记。游标绑定业务日、筛选和每页数量；改变后须刷新。' } },
};
const staySchemas = {
  CheckIn: jsonSchema(stays.CheckInSchema), CheckOut: jsonSchema(stays.CheckOutSchema), ExtendStay: jsonSchema(stays.ExtendStaySchema), MoveStay: jsonSchema(stays.MoveStaySchema),
  RecordCardPrintedNumber: jsonSchema(stays.RecordCardPrintedNumberSchema),
  RecordManualCards: jsonSchema(stays.RecordManualCardsSchema), RecordCardReturn: jsonSchema(stays.RecordCardReturnSchema), RecordCardVoid: jsonSchema(stays.RecordCardVoidSchema), RecordCardLost: jsonSchema(stays.RecordCardLostSchema),
  StayOperationResponse: jsonSchema(stays.StayOperationResponseSchema), StayPreviewResponse: jsonSchema(stayFacts.StayPreviewResponseSchema),
  KeyCardsResponse: jsonSchema(stayFacts.KeyCardsResponseSchema), StaySettingsResponse: jsonSchema(stayFacts.StaySettingsResponseSchema), StayWorklistResponse: jsonSchema(stayFacts.StayWorklistResponseSchema), UpdateStaySettings: jsonSchema(stayFacts.UpdateStaySettingsSchema),
};


const teamTags=['TEAM-01','TEAM-02','TEAM-04','TEAM-05','TEAM-07','TEAM-08','IDC-04','IAM-02'];
function teamWrite(operationId:string,input:string,output:string,parameters:object[]=pathId,capability='reservations.manage',status='200') {
 return {...reservationWrite(operationId,capability,input,output,status,parameters),tags:teamTags};
}
const batchPath=[uuidParameter('batchId')];
const teamPaths={
 '/api/team-categories':{get:reservationRead('listTeamCategories','reservations.read','TeamCategoriesResponse'),post:teamWrite('createTeamCategory','CreateTeamCategory','TeamCategoryResponse',[],'team.categories.manage','201')},
 '/api/team-categories/{id}':{put:teamWrite('updateTeamCategory','UpdateTeamCategory','TeamCategoryResponse',pathId,'team.categories.manage')},
 '/api/team-categories/{id}/archive':{post:teamWrite('archiveTeamCategory','ArchiveTeamCategory','TeamCategoryResponse',pathId,'team.categories.manage')},
 '/api/reservations/{id}/team-roster':{put:{...teamWrite('updateTeamRoster','UpdateTeamRoster','ReservationResponse'),description:'专用名单更新，source/mode/during保持原值；团队按房名单不改住宿/占用/房卡；有住宿历史的个人快照保留。类别改名不回写订单类别快照。'}},
 '/api/team-roster-imports/template':{get:{operationId:'teamRosterTemplate',tags:teamTags,'x-capability':'reservations.manage',security:protectedSecurity,responses:{'200':{description:'唯一名单工作表，姓名/性别/身份证号/联系电话四列文本模板。',content:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':{schema:{type:'string',format:'binary'}}}},...errors}}},
 '/api/team-roster-imports/{batchId}':{
  get:reservationRead('readProtectedTeamRosterBatch','reservations.manage','TeamRosterImportPreviewResponse',batchPath),
  put:{...teamWrite('previewProtectedTeamRoster','TeamRosterImportPreview','TeamRosterImportPreviewResponse',batchPath),description:'当前actor指定稳定batchId；2MiB XLSX，500非空名单行，受限ZIP/XML解析。原Excel不落盘，规范化行独立AEAD保护，敏感文件指纹使用HMAC；响应证件仅打码、错误不回显原值。'}},
 '/api/team-roster-imports/{batchId}/commit':{post:{...teamWrite('commitProtectedTeamRoster','TeamRosterImportCommit','TeamRosterImportCommitResponse',batchPath),description:'仅追加，整个批次原子写受保护草稿；重新核对版本/身份/黑名单，禁止静默丢弃错误或重复行。已导入批次只返回安全原回执；浏览器仅持久UUID。'}},
 '/api/reservations/{id}/team-rooms/add/preview':{post:teamWrite('previewAdditionalTeamRooms','TeamRoomAdd','AllocationPreviewResponse')},
 '/api/reservations/{id}/team-rooms/add':{post:{...teamWrite('addTeamRooms','TeamRoomAdd','TeamRoomAddResponse'),description:'仅新增明确房间，不省略/替换任何原住宿段。原房日期/房卡/身份保持，原持卡待入住不阻止新增别房；新房仍锁定并校验当前占用。'}},
 '/api/reservations/{id}/team-rooms/{stayId}/remove':{post:{...teamWrite('removeTeamRoom','TeamRoomRemove','StayOperationResponse',stayPath),description:'团队减房须先处理本段全部房卡。未实际使用撤回不清扫；用过的退房保留历史/清扫；不改其他房间。普通退房允许待收回的既有语义不变。'}},
 '/api/reservations/{id}/team-allocation/recommend':{post:{...teamWrite('recommendTeamAllocation','TeamAllocationRecommendation','AllocationPreviewResponse'),description:'选中成员为本批，按男女分组共用候选房源；不自动保存、不静默丢成员。'}},
 '/api/reservations/{id}/team-rooms/recommend':{post:{...teamWrite('recommendTeamRooms','TeamRoomRecommendation','AllocationPreviewResponse'),description:'显式按男众/女众分组填写房数；仅给计划房间建议，不由名单推断实际人数或建立个人床位关系。'}},
};
const teamSchemas={
 TeamMetadata:jsonSchema(teams.TeamMetadataSchema),TeamCategory:jsonSchema(teams.TeamCategorySchema),
 TeamCategoriesResponse:jsonSchema(teams.TeamCategoriesResponseSchema),TeamCategoryResponse:jsonSchema(teams.TeamCategoryResponseSchema),
 CreateTeamCategory:jsonSchema(teams.CreateTeamCategorySchema),UpdateTeamCategory:jsonSchema(teams.UpdateTeamCategorySchema),ArchiveTeamCategory:jsonSchema(teams.ArchiveTeamCategorySchema),
 UpdateTeamRoster:jsonSchema(teams.UpdateTeamRosterSchema),TeamRoomAdd:jsonSchema(teams.TeamRoomAddSchema),TeamRoomAddResponse:jsonSchema(teams.TeamRoomAddResponseSchema),TeamRoomRemove:jsonSchema(teams.TeamRoomRemoveSchema),
 TeamAllocationRecommendation:jsonSchema(teams.TeamAllocationRecommendationSchema),TeamRoomRecommendation:jsonSchema(teams.TeamRoomRecommendationSchema),
 TeamRosterImportPreview:jsonSchema(teams.TeamRosterImportPreviewSchema),TeamRosterImportPreviewResponse:jsonSchema(teams.TeamRosterImportPreviewResponseSchema),
 TeamRosterImportCommit:jsonSchema(teams.TeamRosterImportCommitSchema),TeamRosterImportCommitResponse:jsonSchema(teams.TeamRosterImportCommitResponseSchema),
};

const miniSecurity = [{ MiniBearer: [] }];
const uuidWriteParameters = [{ $ref: '#/components/parameters/UuidIdempotencyKey' }];
const taskErrors = {
  '400': response('TaskError', '任务字段或操作编号不符合要求。'),
  '401': response('TaskError', '当前会话已失效，请重新登录。'),
  '403': response('TaskError', '当前员工、绑定或任务能力不允许此操作。'),
  '404': response('TaskError', '任务不存在或当前不可访问。'),
  '409': response('TaskError', '任务状态、版本、负责人或房间可操作状态已改变；仅返回安全任务/房间编号。'),
  '413': response('TaskError', '请求正文超过大小限制。'),
  '500': response('TaskError', '暂时无法确认处理结果，请凭原操作编号核对。'),
};
const taskTags = ['HK-01', 'HK-03', 'HK-04', 'HK-05', 'HK-06', 'HK-07', 'IAM-02', 'IAM-04'];
const taskQueryParameters = Object.entries(housekeeping.TaskQuerySchema.shape).map(([name, schema]) => ({ name, in: 'query', required: false, schema: jsonSchema(schema.unwrap()) }));
function taskRead(operationId: string, capability: string, output: string, parameters: object[] = [], isMini = false) {
  return { operationId, tags: taskTags, 'x-capability': capability, 'x-audience': isMini ? 'MINIPROGRAM' : 'WEB',
    'x-allowed-roles': capability === 'tasks.manage' ? ['ADMIN', 'FRONT_DESK'] : ['ADMIN', 'FRONT_DESK', 'HOUSEKEEPING'],
    security: isMini ? miniSecurity : protectedSecurity, parameters,
    responses: { '200': response(output, '仅房间、任务和员工摘要；不含订单、住客、房卡或来源事实。'), ...taskErrors } };
}
function taskWrite(operationId: string, capability: string, input: string, parameters: object[] = pathId, isMini = false, status = '200') {
  return { ...taskRead(operationId, capability, 'TaskResponse', parameters, isMini),
    parameters: [...parameters, ...(isMini ? [] : writeParameters.slice(0, 2)), ...uuidWriteParameters],
    requestBody: { required: true, content: { 'application/json': { schema: schemaReference(input) } } },
    description: '先按当前岗位、会话和绑定重新授权，再核对版本及幂等回执；同键仅重放原安全结果。',
    responses: { [status]: response('TaskResponse', '任务及派生房态；执行人、执行时间由服务器记录。'), ...taskErrors } };
}
const taskReceiptPath = [...pathId, uuidParameter('key')];
const housekeepingPaths = {
  '/api/tasks': { get: { ...taskRead('listTasks', 'tasks.read', 'TaskPage', taskQueryParameters), description: '默认只列未完成任务；显式 status 可查历史。按 UUID 游标分页，最多100条。' },
    post: { ...taskWrite('createTask', 'tasks.manage', 'TaskCreate', [], false, '201'), description: '只创建维修或巡房。维修可同时建立有限计划停用；未完成时另保留实际准入阻塞。清扫只能由住宿流程自动生成。' } },
  '/api/tasks/options': { get: taskRead('readTaskOptions', 'tasks.read', 'TaskOptions') },
  '/api/tasks/operations/{key}': { get: { ...taskRead('readTaskCreationReceipt', 'tasks.manage', 'TaskOperationReceipt', [uuidParameter('key')]), description: '创建结果未知时仅凭原 UUID 查询本人网页任务回执；NOT_FOUND 不证明尚未提交。' } },
  '/api/tasks/{id}': { get: taskRead('readTask', 'tasks.read', 'TaskResponse', pathId) },
  '/api/tasks/{id}/claim': { post: taskWrite('claimTask', 'tasks.claim', 'TaskVersion') },
  '/api/tasks/{id}/start': { post: taskWrite('startTask', 'tasks.start', 'TaskVersion') },
  '/api/tasks/{id}/complete': { post: { ...taskWrite('completeTask', 'tasks.read', 'TaskComplete'),
    'x-task-type-capabilities': { CLEANING: 'tasks.cleaning.complete', INSPECTION: 'tasks.inspection.complete', MAINTENANCE: 'tasks.maintenance.complete' },
    description: '显式确认、当前负责人和按任务类型能力均须通过；清扫不得在有人在住时完成。维修完成仅结束自身停用。已完成任务用新键不能再次完成。' } },
  '/api/tasks/{id}/assign': { post: taskWrite('assignTask', 'tasks.manage', 'TaskAssign') },
  '/api/tasks/{id}/cancel': { post: { ...taskWrite('cancelTask', 'tasks.manage', 'TaskCancel'), description: '仅巡房或未关联停用的维修可以取消；清扫与关联维修不能取消以绕过实际处理。' } },
  '/api/tasks/{id}/operations/{key}': { get: { ...taskRead('readTaskReceipt', 'tasks.read', 'TaskOperationReceipt', taskReceiptPath), description: '仅本人、当前任务、网页范围的回执；读取前重新核对当前权限及原操作能力。' } },
  '/api/mini/tasks': { get: taskRead('listMiniTasks', 'tasks.read', 'TaskPage', taskQueryParameters, true) },
  '/api/mini/tasks/options': { get: { ...taskRead('readMiniTaskOptions', 'tasks.read', 'TaskOptions', [], true), description: '仅楼栋楼层选项，assignees 恒为空。' } },
  '/api/mini/tasks/{id}': { get: taskRead('readMiniTask', 'tasks.read', 'TaskResponse', pathId, true) },
  '/api/mini/tasks/{id}/claim': { post: taskWrite('claimMiniTask', 'tasks.claim', 'TaskVersion', pathId, true) },
  '/api/mini/tasks/{id}/start': { post: taskWrite('startMiniTask', 'tasks.start', 'TaskVersion', pathId, true) },
  '/api/mini/tasks/{id}/complete': { post: { ...taskWrite('completeMiniTask', 'tasks.read', 'TaskComplete', pathId, true),
    'x-task-type-capabilities': { CLEANING: 'tasks.cleaning.complete', INSPECTION: 'tasks.inspection.complete' },
    description: '小程序仅可完成清扫或巡房；管理员的小程序凭据也不能完成维修。须显式确认和当前负责人授权。' } },
  '/api/mini/tasks/{id}/operations/{key}': { get: { ...taskRead('readMiniTaskReceipt', 'tasks.read', 'TaskOperationReceipt', taskReceiptPath, true), description: '仅本人的当前小程序绑定范围；解绑、撤岗或过期后不能读取旧回执，NOT_FOUND 不能当作未执行证明。' } },
  '/api/mini/tasks/{id}/operations/{key}/abandon': { post: { ...taskRead('abandonMiniTaskOperation', 'tasks.read', 'TaskOperationReceipt', [], true),
    parameters: [...taskReceiptPath, ...uuidWriteParameters], description: '有回执时返回原结果，否则封存当前绑定和任务下的原操作编号。' } },
};
const housekeepingSchemas = {
  TaskSummary: jsonSchema(housekeeping.TaskSummarySchema), TaskResponse: jsonSchema(housekeeping.TaskResponseSchema),
  TaskPage: jsonSchema(housekeeping.TaskPageSchema), TaskOptions: jsonSchema(housekeeping.TaskOptionsSchema), TaskQuery: jsonSchema(housekeeping.TaskQuerySchema),
  TaskCreate: jsonSchema(housekeeping.TaskCreateSchema), TaskVersion: jsonSchema(housekeeping.TaskVersionSchema), TaskComplete: jsonSchema(housekeeping.TaskCompleteSchema),
  TaskAssign: jsonSchema(housekeeping.TaskAssignSchema), TaskCancel: jsonSchema(housekeeping.TaskCancelSchema),
  TaskOperationReceipt: jsonSchema(housekeeping.TaskOperationReceiptSchema), TaskError: jsonSchema(housekeeping.TaskErrorSchema),
};
const wechatTags = ['HK-02', 'HK-06', 'IAM-02', 'IAM-03', 'IAM-04'];
function wechatRead(operationId: string, output: string, parameters: object[] = []) {
  return { operationId, tags: wechatTags, 'x-capability': 'wechat.bindings.manage', 'x-allowed-roles': ['ADMIN'], 'x-audience': 'WEB',
    security: protectedSecurity, parameters, responses: { '200': response(output, '仅员工、绑定和邀请的安全元信息。'), ...errors } };
}
function wechatWrite(operationId: string, input: string, output: string, parameters: object[] = pathId, status = '200') {
  return { ...wechatRead(operationId, output, parameters), parameters: [...parameters, ...writeParameters.slice(0, 2), ...uuidWriteParameters],
    requestBody: { required: true, content: { 'application/json': { schema: schemaReference(input) } } },
    responses: { [status]: response(output, '操作结果；持久化回执不含可用凭据。'), ...errors },
  };
}
function miniWrite(operationId: string, input: string, output: string) {
  return { operationId, tags: wechatTags, 'x-audience': 'MINIPROGRAM', security: miniSecurity, parameters: uuidWriteParameters,
    requestBody: { required: true, content: { 'application/json': { schema: schemaReference(input) } } },
    responses: { '200': response(output, '当前小程序会话的操作结果。'), ...errors, '503': response('ApiError', '尚未配置微信登录服务。') } };
}
const miniLoginOperation = miniWrite('loginMini', 'MiniLoginRequest', 'MiniLoginResponse');
const wechatPaths = {
  '/api/wechat/bindings': { get: wechatRead('listWechatBindings', 'WechatBindingsResponse') },
  '/api/wechat/invitations': { get: wechatRead('listWechatInvitations', 'WechatInvitationsResponse'),
    post: { ...wechatWrite('createWechatInvitation', 'CreateWechatInvitation', 'WechatInvitationResponse', [], '201'), description: '24小时一次有效邀请码仅首次响应可见；幂等重放 code=null/codeAvailable=false，丢失后由管理员撤销并重新发放。新邀请使未用旧邀请失效，不自动解除绑定。' } },
  '/api/wechat/invitations/{id}/revoke': { post: wechatWrite('revokeWechatInvitation', 'RevokeWechatInvitation', 'WechatInvitationMetadataResponse') },
  '/api/wechat/bindings/{id}/revoke': { post: { ...wechatWrite('revokeWechatBinding', 'RevokeWechatBinding', 'WechatBindingResponse'), description: '撤销绑定、关联小程序会话与未用邀请；网页会话不受影响。' } },
  '/api/wechat/operations/{key}': { get: { ...wechatRead('readWechatOperationReceipt', 'WechatOperationReceipt', [uuidParameter('key')]), description: '当前管理员本人的安全回执，不返回邀请码、bearer、openid 或 session_key。' } },
  '/api/mini/auth/login': { post: { ...miniLoginOperation, security: [],
    responses: { ...miniLoginOperation.responses, '201': response('MiniLoginResponse', '首次交换成功，凭据仅本次返回；相同尝试重放用200要求重新登录。') },
    description: '微信交换发生在事务外。开发测试仅模拟器；未配置生产 provider 时明确不可用。token 仅首次响应，重复 attempt UUID 返回 REAUTHENTICATE。UNBOUND有效5分钟，BOUND有效8小时。' } },
  '/api/mini/session': { get: { operationId: 'readMiniSession', tags: wechatTags, 'x-audience': 'MINIPROGRAM', 'x-capability': 'session.read', security: miniSecurity,
    responses: { '200': response('MiniSessionResponse', '当前员工、绑定和岗位与小程序允许列表的交集，不含 token、roles 或 CSRF。'), ...errors } } },
  '/api/mini/binding': { post: { ...miniWrite('bindMiniStaff', 'MiniBindRequest', 'MiniBindResponse'), description: 'UNBOUND bearer加一次有效邀请码绑定员工；同一个token晋升并延长为8小时，不颁发新的可重放凭据。当前会话可核对匹配的原绑定操作。' } },
  '/api/mini/logout': { post: { ...miniWrite('logoutMini', 'MiniLogout', 'MiniLogoutResponse'), 'x-capability': 'session.read', description: '仅撤销当前小程序 token，不撤销网页会话。' } },
};
const wechatSchemas = {
  MiniLoginRequest: jsonSchema(mini.MiniLoginRequestSchema), MiniLoginResponse: jsonSchema(mini.MiniLoginResponseSchema),
  MiniSession: jsonSchema(mini.MiniSessionSchema), MiniSessionResponse: jsonSchema(mini.MiniSessionResponseSchema),
  MiniBindRequest: jsonSchema(mini.MiniBindRequestSchema), MiniBindResponse: jsonSchema(mini.MiniBindResponseSchema),
  MiniLogout: jsonSchema(mini.MiniLogoutSchema), MiniLogoutResponse: jsonSchema(mini.MiniLogoutResponseSchema),
  WechatBinding: jsonSchema(mini.WechatBindingSchema), WechatBindingResponse: jsonSchema(mini.WechatBindingResponseSchema), WechatBindingsResponse: jsonSchema(mini.WechatBindingsResponseSchema),
  WechatInvitation: jsonSchema(mini.WechatInvitationSchema), WechatInvitationsResponse: jsonSchema(mini.WechatInvitationsResponseSchema),
  CreateWechatInvitation: jsonSchema(mini.CreateWechatInvitationSchema), WechatInvitationResponse: jsonSchema(mini.WechatInvitationResponseSchema),
  WechatInvitationMetadataResponse: jsonSchema(mini.WechatInvitationMetadataResponseSchema), RevokeWechatInvitation: jsonSchema(mini.RevokeWechatInvitationSchema),
  RevokeWechatBinding: jsonSchema(mini.RevokeWechatBindingSchema), WechatOperationReceipt: jsonSchema(mini.WechatOperationReceiptSchema),
};

/** Documentation-only subpath; production code imports the smaller main entry. */
export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: '香海禅寺客房系统 v2 API 契约', version: '0.6.0',
    description: '仅记录已实现的正式接口。服务器每次请求重新核验有效岗位；网页可见性不能代替授权。钉钉登录、审批和工作通知通过独立 provider 端口；本地测试仅使用合成服务。',
  },
  tags: [{ name: 'RES-01', description: '预订名单与逐人处理' }, { name: 'RES-06', description: '幂等和安全回执' }, { name: 'RES-07', description: '受保护服务器草稿' }, { name: 'ALLOC-01', description: '前台确认分房' }, { name: 'IDC-04', description: '证件保护与打码' }, { name: 'INV-01', description: '房源资料与导入' }, { name: 'INV-02', description: '床位管理' }, { name: 'INV-03', description: '按区间停用' }, { name: 'INV-04', description: '由事实计算房态' }, { name: 'INV-05', description: '楼层平面图与请求竞态' }, { name: 'IAM-02', description: '能力点授权与严格契约' }, { name: 'IAM-04', description: '服务器会话与即时撤权' },
    { name: 'IAM-05', description: '开发登录不进入正式接口' }, { name: 'OPS-01', description: '脱敏审计' }, { name: 'OPS-04', description: '健康检查与结构化错误' }],
  paths: {
    '/api/card-batches': {
      get: {
        ...reservationRead('listCardBatches', reservationReadCapability, 'CardBatchList',
          Object.entries(ledger.CardBatchQuerySchema.shape).map(([name, field]) => ({
            name, in: 'query', required: false, schema: jsonSchema(field),
            ...(name === 'q' ? { deprecated: true, description: '仅兼容旧客户端。有关键词请改用 POST /api/card-batches/search。' } : {}),
          }))),
        tags: ['LED-03'], description: '默认在用含过期未收，按到期日筛选时含首尾两天。按制卡时间倒序分页。',
      },
      post: {
        ...reservationWrite('createCardBatch', reservationManageCapability, 'CreateCardBatch', 'CardBatchResponse', '201', []),
        tags: ['LED-01', 'LED-02'], description: '占房区间为北京时间今天至到期日次日，左闭右开。旧卡风险确认使用原幂等键和 confirmCardRisk，改为只登记需换新键。',
      },
    },
    '/api/card-batches/search': {
      post: {
        ...reservationWrite('searchCardBatches', reservationReadCapability, 'CardBatchQuery', 'CardBatchList', '200', []),
        tags: ['LED-03'], description: '台账只读筛选。关键词仅放请求正文，沿用列表的筛选和分页规则，不保存查询回执。',
        responses: { '200': response('CardBatchList', '匹配的房卡批次与分页信息。'), ...errors },
      },
    },
    '/api/card-batches/{id}/returns': {
      post: { ...reservationWrite('returnBatchCards', reservationManageCapability, 'ReturnCards', 'CardBatchResponse'),
        tags: ['LED-04'], description: '本次收回张数累加。count 为 0 时至少确认必达注销或离店之一，未收张数不变。确认离店时按 departureLinkIds 退所选在住房间，未指定时结束本批次全部在住段。' },
    },
    '/api/card-batches/{id}/rooms': {
      patch: { ...reservationWrite('editCardBatchRooms', reservationManageCapability, 'EditCardBatchRooms', 'CardBatchResponse'),
        tags: ['LED-02'], description: '加房按制卡相同规则占房，确认旧卡风险沿用原幂等键。移除仅用于未使用的房间，按关联编号操作并说明原因。' },
    },
    '/api/card-batches/imports/preview': {
      post: { ...reservationWrite('previewCardLedgerImport', manage, 'UploadFile', 'LedgerImportPreview', '200', []),
        tags: ['LED-07'], 'x-allowed-roles': ['ADMIN'], description: '按 Excel 行号返回错误和房号候选，预览有效 30 分钟。' },
    },
    '/api/card-batches/imports/{id}/commit': {
      post: { ...reservationWrite('commitCardLedgerImport', manage, 'LedgerImportCommit', 'LedgerImportResult'),
        tags: ['LED-07'], 'x-allowed-roles': ['ADMIN'], description: '按行确认历史批次及房间关联，写入时按行去重。' },
    },
    ...accountPaths,
    ...inventoryPaths,
    ...reservationPaths,
    ...stayPaths,
    ...teamPaths,
    ...housekeepingPaths,
    ...wechatPaths,
    ...dingTalkPaths,
    ...peoplePaths,
    ...reportPaths,
    ...devicePaths,
    '/api/health/live': { get: { operationId: 'liveness', tags: ['OPS-04', 'IAM-05'], security: [], responses: { '200': response('Health', 'API 进程存活。'), '500': errors['500'] } } },
    '/api/health/ready': { get: { operationId: 'readiness', tags: ['OPS-04', 'IAM-05'], security: [], responses: { '200': response('Health', '数据库查询可用。'), '500': errors['500'] } } },
    '/api/auth/uat-password/config': { get: { operationId: 'uatPasswordConfig', tags: ['IAM-01'], security: [],
      responses: { '200': response('UatPasswordConfig', '是否开放独立 UAT 账号登录；不返回账号。'), ...errors } } },
    '/api/auth/uat-password/login': { post: { operationId: 'uatPasswordLogin', 'x-audience': 'WEB_AUTH', tags: ['IAM-01', 'IAM-04'], security: [],
      description: '仅 UAT，默认关闭、生产禁止。每次登录单独验证密码并创建会话；不自动重发，未知结果读取 /api/session 核对。账号预算每15分钟10次，全局100次，重启不重置。',
      parameters: [{ $ref: '#/components/parameters/Origin' }, { $ref: '#/components/parameters/UuidIdempotencyKey' }],
      requestBody: { required: true, content: { 'application/json': { schema: schemaReference('UatPasswordLogin') } } },
      responses: { '201': response('Session', '会话已建立并设置 HttpOnly Secure SameSite=Strict cookies。'), '429': response('ApiError', '登录尝试过多。'), '503': response('ApiError', '登录未开放。'), ...errors } } },
    '/api/session': { get: { operationId: 'readOwnSession', tags: ['IAM-02', 'IAM-04'], 'x-capability': 'session.read', 'x-allows-unassigned-staff': true,
      security: protectedSecurity, responses: { '200': response('Session', '当前员工、有效岗位、能力和 CSRF token。'), ...errors } } },
    '/api/staff': { get: { operationId: 'listStaff', tags: ['IAM-02'], 'x-capability': 'staff.read', 'x-allowed-roles': ['ADMIN'],
      security: protectedSecurity, responses: { '200': response('StaffList', '员工与有效岗位。'), ...errors } } },
    '/api/staff/{id}/access': { put: { operationId: 'changeStaffAccess', tags: ['IAM-02', 'IAM-04'], 'x-capability': 'staff.manage', 'x-allowed-roles': ['ADMIN'],
      security: protectedSecurity, parameters: [uuidParameter('id'), ...writeParameters],
      requestBody: { required: true, content: { 'application/json': { schema: schemaReference('StaffRoleMutation') } } },
      responses: { '200': response('StaffAccess', '岗位/启用状态已保存；同键重放返回原结果。'), ...errors } } },
    '/api/logout': { post: { operationId: 'endOwnSession', tags: ['IAM-04'], 'x-capability': 'session.read',
      description: '按当前会话撤销，并清除两个 cookie；允许对已撤销/过期会话用原 cookie 和原幂等键核对退出结果。',
      security: protectedSecurity, parameters: writeParameters,
      responses: { '200': { ...response('Logout', '会话已结束。'), headers: { 'Set-Cookie': { description: '清除 hms_session 与 hms_csrf 两个 cookie。', schema: { type: 'string' } } } }, ...errors } } },
    '/api/audit/{entityType}/{id}': { get: { operationId: 'readEntityAudit', tags: ['IAM-02', 'OPS-01'], 'x-capability': 'audit.read', 'x-allowed-roles': ['ADMIN'],
      security: protectedSecurity, parameters: [{ name: 'entityType', in: 'path', required: true, schema: { type: 'string', enum: ['staff', 'session', 'outbox', 'building', 'floor', 'room_type', 'room', 'room_closure', 'card_batch', 'inventory_import_batch', 'reservation', 'reservation_draft', 'approval_inbox', 'approval_mapping', 'approval_correction_draft', 'approval_backfill', 'approval_operation', 'notification_settings', 'notification_template', 'report_export'] } }, { name: 'id', in: 'path', required: true, description: '实体UUID；通知配置使用singleton，通知模板使用固定topic。', schema: { type: 'string', maxLength: 100 } },
        { name: 'after', in: 'query', required: false, description: '本实体上一页的最后一条审计 ID。', schema: { type: 'string', format: 'uuid' } }],
      responses: { '200': response('AuditPage', '最多 100 条脱敏审计，下一页游标为空表示结束。'), ...errors } } },
    '/api/operations/health': { get: { operationId: 'readOperationsHealth', tags: ['IAM-02', 'OPS-04', 'OPS-06'], 'x-capability': 'audit.read', 'x-allowed-roles': ['ADMIN'],
      security: protectedSecurity, responses: { '200': response('OperationsHealth', '备份、恢复状态和按状态分组的发件箱条数。'), ...errors } } },
  },
  components: {
    securitySchemes: {
      DeviceCredential: { type: 'http', scheme: 'Device', description: 'Authorization: Device <UUID>.<secret>; independent device credential, never a staff session.' },
      MiniBearer: { type: 'http', scheme: 'bearer', description: '独立小程序服务器会话。不能访问任何网页接口；每次请求核验有效绑定、员工状态与当前能力交集。' },
      SessionCookie: { type: 'apiKey', in: 'cookie', name: 'hms_session', description: '服务器会话凭据；httpOnly、SameSite=Strict；正式 HTTPS 环境 Secure。' },
      CsrfCookie: { type: 'apiKey', in: 'cookie', name: 'hms_csrf', description: '与服务器会话绑定的随机值；每次认证均核对；写操作另需 x-csrf-token 与同源 Origin。' },
    },
    parameters: {
      UuidIdempotencyKey: { name: 'idempotency-key', in: 'header', required: true, description: '客户端生成且稳定保留本次操作 UUID；未知结果按原键查询，不持久化原始请求或凭据。', schema: { type: 'string', format: 'uuid' } },
      Origin: { name: 'Origin', in: 'header', required: true, description: '必须与服务端配置的网页来源完全一致。', schema: { type: 'string', format: 'uri' } },
      CsrfToken: { name: 'x-csrf-token', in: 'header', required: true, description: '取自当前 Session.csrfToken。', schema: { type: 'string', minLength: 32, maxLength: 256 } },
      IdempotencyKey: { name: 'idempotency-key', in: 'header', required: true, description: '每次写操作稳定复用；相同键与不同正文会被拒绝。', schema: { type: 'string', minLength: 8, maxLength: 200, pattern: '^[A-Za-z0-9_.:-]{8,200}$' } },
    },
    schemas: {
      CreateCardBatch: jsonSchema(ledger.CreateCardBatchSchema, 'input'),
      CardBatchQuery: jsonSchema(ledger.CardBatchQuerySchema, 'input'),
      ReturnCards: jsonSchema(ledger.ReturnCardsSchema),
      EditCardBatchRooms: jsonSchema(ledger.EditCardBatchRoomsSchema, 'input'),
      CardBatchResponse: jsonSchema(ledger.CardBatchResponseSchema),
      CardBatchList: jsonSchema(ledger.CardBatchListSchema),
      LedgerImportPreview: jsonSchema(ledgerImport.LedgerImportPreviewSchema),
      LedgerImportCommit: jsonSchema(ledgerImport.LedgerImportCommitSchema, 'input'),
      LedgerImportResult: jsonSchema(ledgerImport.LedgerImportResultSchema),
      ...accountSchemas,
      ...dingTalkSchemas,
      ...peopleSchemas,
      ...reportSchemas,
      ...deviceSchemas,
      ...inventorySchemas,
      ...reservationSchemas,
      ...staySchemas, ...teamSchemas, ...housekeepingSchemas, ...wechatSchemas,
      UatPasswordConfig: jsonSchema(UatPasswordConfigSchema), UatPasswordLogin: jsonSchema(UatPasswordLoginSchema),
      ApiError: jsonSchema(apiErrorSchema), Health: jsonSchema(healthResponseSchema), Session: jsonSchema(sessionSchema),
      StaffList: jsonSchema(staffListSchema), StaffAccess: jsonSchema(staffAccessSchema), StaffRoleMutation: jsonSchema(staffRoleMutationSchema),
      Logout: jsonSchema(logoutResponseSchema), AuditPage: jsonSchema(auditPageSchema), OperationsHealth: jsonSchema(operationsHealthSchema),
    },
  },
};
