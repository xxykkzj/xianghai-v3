import { z } from 'zod';
import * as devices from './devices.js';
import * as commands from './device-command-requests.js';
import * as roomCheckout from './room-checkout.js';
import * as deviceMove from './device-move.js';
import * as departureDevice from './departure-device.js';
function jsonSchema(schema: z.ZodType) { const value = z.toJSONSchema(schema, { target: 'draft-2020-12' }); delete value.$schema; return value; }
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const response = (name: string, description: string) => ({ description, content: { 'application/json': { schema: ref(name) } } });
const errors = Object.fromEntries(['400', '401', '403', '404', '409', '500'].map(status => [status, response('ApiError', '结构化中文错误；不包含设备秘密、配对码或个人信息。')]));
const security = [{ SessionCookie: [], CsrfCookie: [] }];
const id = (name = 'id') => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });
const read = (operationId: string, output: string, capability = 'devices.read', parameters: object[] = []) => ({ operationId, tags: ['DEV-02', 'DEV-04', 'DEV-05'], 'x-audience': 'WEB', 'x-capability': capability, 'x-allowed-roles': capability === 'devices.manage' ? ['ADMIN'] : ['ADMIN', 'FRONT_DESK'], security, parameters, responses: { '200': response(output, '当前授权桌位内的安全设备状态。'), ...errors } });
const write = (operationId: string, input: string, output: string, status = '200', parameters: object[] = [], capability = 'devices.manage') => ({ ...read(operationId, output, capability), parameters: [...parameters, { $ref: '#/components/parameters/Origin' }, { $ref: '#/components/parameters/CsrfToken' }, { $ref: '#/components/parameters/UuidIdempotencyKey' }], requestBody: { required: true, content: { 'application/json': { schema: ref(input) } } }, responses: { [status]: response(output, '事务内复核当前岗位并保存幂等回执与审计。'), ...errors } });
const bridge = (operationId: string, input: string, output: string, pairing = false) => ({ operationId, tags: ['DEV-02', 'DEV-04', 'DEV-05'], 'x-audience': pairing ? 'DEVICE_PAIR' : 'DEVICE', security: pairing ? [] : [{ DeviceCredential: [] }], parameters: [{ $ref: '#/components/parameters/UuidIdempotencyKey' }], requestBody: { required: true, content: { 'application/json': { schema: ref(input) } } }, responses: { '200': response(output, '设备专属严格回执，无员工会话和个人信息。'), ...errors } });
export const devicePaths = {
  '/api/reservations/{id}/departure-device-preview': { post: { ...write('previewDepartureDevices', 'DepartureDevicePreviewRequest', 'DepartureDevicePreviewResponse', '200', [id()], 'reservations.manage'), tags: ['KEY-09'], description: '只读核对本次实际退房或换房：按实际在住事实跨订单计算最后离开后的设备房间候选；不预留房间或授权执行。提交仍在房间锁内重验；补记和纯释放保留容量不触发当前门锁。', responses: { '200': response('DepartureDevicePreviewResponse', '当前离店选择对应的安全房间候选；不含住客、卡号或设备秘密，不创建命令。'), ...errors } } },
  '/api/reservations/{id}/stays/{stayId}/device-move-preparations': { post: { ...write('prepareDeviceMove', 'PrepareDeviceMove', 'DeviceMovePreparationResponse', '201', [id(), id('stayId')], 'devices.commands'), description: '仅即时设备换房。固定源订单与目标房间快照，先准备目标卡；不创建目标入住、不结束源入住。' } },
  '/api/device-move-preparations/{id}': { get: { ...read('readOwnDeviceMovePreparation', 'DeviceMovePreparationResponse', 'devices.commands', [id()]), description: '仅本人当前授权桌位范围；逐卡事实只供现场核对。canCommit 表示当前可继续，最终换房事务仍重验。' } },
  '/api/device-move-preparations/{id}/commands': { post: { ...write('reissueDeviceMove', 'ReissueDeviceMove', 'DeviceMovePreparationResponse', '201', [id()], 'devices.commands'), description: '结果未知须先经真实 READ 核对并明确允许重发；重复请求用原幂等键，不自动重发实体指令。' } },
  '/api/device-move-preparations/{id}/reconciliations': { post: write('reconcileDeviceMove', 'ReconcileDeviceMove', 'DeviceMovePreparationResponse', '201', [id()], 'devices.commands') },
  '/api/device-move-preparations/{id}/recoveries': { post: { ...write('recoverConsumedDeviceMoveCard', 'RecoverDeviceMoveCard', 'DeviceMovePreparationResponse', '201', [id()], 'devices.commands'), description: '换房完成后，以当前目标住宿版本和新 READ 证据显式补登记迟到卡；不复用原源住宿版本，不再次换房或发卡。' } },
  '/api/device-move-operations/{key}': { get: { ...read('readDeviceMoveReceipt', 'DeviceMoveOperationReceipt', 'devices.commands', [id('key')]), description: '本人换房准备、补卡和核对回执；读取时重验当前授权。NOT_FOUND 不证明实体动作未发生。' } },
  '/api/rooms/checkout-operations/{key}': { get: read('readRoomCheckoutReceipt', 'RoomCheckoutOperationReceipt', 'reservations.manage', [id('key')]) },
  '/api/rooms/{roomId}/checkout-intents': { get: read('readRoomCheckoutIntents', 'RoomCheckoutsResponse', 'reservations.read', [id('roomId')]) },
  '/api/rooms/{roomId}/lock-checkout-preview': { get: read('previewRoomLockCheckout', 'RoomCheckoutPreview', 'reservations.read', [id('roomId')]) },
  '/api/rooms/{roomId}/checkout-intents/{id}/dispatch': { post: write('dispatchRoomLockCheckout', 'DispatchRoomCheckout', 'RoomCheckoutResponse', '200', [id('roomId'), id()], 'devices.commands') },
  '/api/rooms/{roomId}/confirm-lock-checkout': { post: write('confirmPerformedRoomLockCheckout', 'ConfirmRoomCheckout', 'RoomCheckoutResponse', '200', [id('roomId')], 'reservations.manage') },
  '/api/device-commands/{id}/reconciliations': { post: write('reconcileOwnDeviceCommand', 'ReconcileDeviceCommand', 'StaffDeviceCommandResponse', '201', [id()], 'devices.commands') },
  '/api/device-commands': { post: write('createStaffDeviceCommand', 'CreateDeviceCommand', 'StaffDeviceCommandResponse', '201', [], 'devices.commands') },
  '/api/device-commands/{id}': { get: read('readOwnDeviceCommand', 'StaffDeviceCommandResponse', 'devices.commands', [id()]) },
  '/api/device-commands/operations/{key}': { get: read('readDeviceCommandReceipt', 'DeviceCommandOperationReceipt', 'devices.commands', [id('key')]) },
  '/api/desks': { get: read('listDeviceDesks', 'DesksResponse'), post: write('createDeviceDesk', 'CreateDesk', 'DeskResponse', '201') },
  '/api/desks/{id}': { put: write('updateDeviceDesk', 'UpdateDesk', 'DeskResponse', '200', [id()]) },
  '/api/devices': { get: read('listDevices', 'DevicesResponse') },
  '/api/devices/operations/{key}': { get: { ...read('readDeviceOperationReceipt', 'DeviceOperationReceipt', 'devices.manage', [id('key')]), description: '仅本人device.*操作。配对码永不出现在存储的回执里；NOT_FOUND不证明写入尚未发生。' } },
  '/api/devices/{id}/revoke': { post: write('revokeDevice', 'RevokeDevice', 'DeviceResponse', '200', [id()]) },
  '/api/device-pairings': { get: read('listDevicePairings', 'DevicePairingsResponse', 'devices.manage'), post: { ...write('createDevicePairing', 'CreateDevicePairing', 'CreateDevicePairingResponse', '201'), description: '一次性配对码十分钟有效，仅首次响应包含code。原键重试和操作回执code为null，codeAvailable为false。' } },
  '/api/device-pairings/{id}/revoke': { post: write('revokeDevicePairing', 'RevokeDevicePairing', 'DevicePairingResponse', '200', [id()]) },
  '/api/bridge/pair': { post: { ...bridge('pairDevice', 'PairDevice', 'PairDeviceResponse', true), description: '桥接先持久化自行生成的随机设备秘密，再提交配对码和稳定UUID。服务器仅保存摘要；响应丢失用同一请求恢复原设备，不能换秘密。' } },
  '/api/bridge/commands/claim': { post: { ...bridge('claimDeviceCommand', 'DeviceClaim', 'DeviceClaimResponse'), description: '最多长轮询20秒，等待期间不占用数据库连接。已领取或结果未知的命令不再交付；原键重试仅返回空领取结果。' } },
  '/api/bridge/commands/{id}/result': { post: { ...bridge('reportDeviceCommandResult', 'DeviceCommandResult', 'DeviceCommandAccepted'), parameters: [id(), { $ref: '#/components/parameters/UuidIdempotencyKey' }], description: '当前有效设备只能回报本设备已领取命令；先持久化不可变逐卡物理事实。矛盾回报拒绝，超时未知允许迟到的首次回报。' } },
  '/api/bridge/heartbeat': { post: { ...bridge('heartbeatDevice', 'DeviceHeartbeat', 'DeviceResponse'), description: '只接受设备专属Authorization，员工cookie不能替代；事务内重验桌位和吊销。重复原键不刷新心跳时间。' } },
};
// Runtime schemas are the source for documented response and request shapes.
export const deviceSchemas = Object.fromEntries(Object.entries({ ...devices, ...commands, ...roomCheckout, ...deviceMove, ...departureDevice }).flatMap(([name, value]) => name.endsWith('Schema') && value instanceof z.ZodType ? [[name.slice(0, -6), jsonSchema(value)]] : []));
