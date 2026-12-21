import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { operationsHealthSchema, apiErrorSchema, staffRoleMutationSchema, sessionSchema, UpdateBedsSchema, RoomSummarySchema, RoomOptionsResponseSchema, BusinessDateSchema, ImportPreviewResponseSchema, SaveReservationDraftSchema, AllocationPlanSchema, DraftResponseSchema, OperationReceiptSchema, CheckInSchema, CheckOutSchema, MoveStaySchema, StayOperationResponseSchema, StaySettingsResponseSchema } from '../src/index.js';
import { openApiDocument } from '../src/openapi.js';

function jsonSchema(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  delete json.$schema;
  return json;
}
describe('IAM-02 IAM-04 IAM-05 production OpenAPI contracts', () => {
  it('IAM-05 documents exactly the implemented production routes and omits development login', () => {
    expect(Object.keys(openApiDocument.paths).sort()).toEqual([
      '/api/card-batches', '/api/card-batches/search', '/api/card-batches/{id}/returns', '/api/card-batches/{id}/rooms',
      '/api/card-batches/imports/preview', '/api/card-batches/imports/{id}/commit',
      '/api/auth/password/config', '/api/auth/password/login', '/api/account', '/api/account/name', '/api/account/password', '/api/account/sessions', '/api/account/logout-all', '/api/accounts', '/api/accounts/{id}/name', '/api/accounts/{id}/password',
      '/api/auth/uat-password/config', '/api/auth/uat-password/login',
      '/api/people','/api/people/search','/api/people/stay-history/search','/api/people/{id}','/api/people/{id}/archive','/api/people/{id}/restore','/api/people/{id}/visits','/api/people/{id}/identity',
      '/api/people/operations/{key}','/api/people/exports','/api/people/exports/{key}/file','/api/people/settings','/api/people/identity-rotation',
      '/api/blacklist-entries','/api/blacklist-entries/search','/api/blacklist-entries/{id}','/api/blacklist-operations/{key}','/api/blacklist-template.xlsx','/api/blacklist-imports/{id}','/api/blacklist-imports/{id}/commit',
      '/api/reservations/{id}/departure-device-preview',
      '/api/rooms/checkout-operations/{key}', '/api/rooms/{roomId}/checkout-intents', '/api/rooms/{roomId}/lock-checkout-preview', '/api/rooms/{roomId}/checkout-intents/{id}/dispatch', '/api/rooms/{roomId}/confirm-lock-checkout', '/api/device-commands/{id}/reconciliations',
      '/api/desks', '/api/desks/{id}', '/api/devices', '/api/devices/{id}/revoke', '/api/devices/operations/{key}',
      '/api/device-pairings', '/api/device-pairings/{id}/revoke', '/api/bridge/pair', '/api/bridge/heartbeat', '/api/bridge/commands/claim', '/api/bridge/commands/{id}/result',
      '/api/device-commands', '/api/device-commands/{id}', '/api/device-commands/operations/{key}', '/api/key-cards/{cardId}/printed-number',
      '/api/reports/dashboard', '/api/reports/usage', '/api/reports/exports', '/api/reports/exports/{key}/file', '/api/reports/operations/{key}',
      '/api/auth/dingtalk/config','/api/auth/dingtalk/challenges','/api/auth/dingtalk/exchange',
      '/api/approvals','/api/approvals/{id}','/api/approvals/operations/{key}','/api/approvals/{id}/correction-drafts','/api/approval-correction-drafts/{draftId}','/api/approvals/{id}/retry','/api/approvals/{id}/ignore','/api/approvals/{id}/closure',
      '/api/approval-stream-status','/api/approval-mappings','/api/approval-mappings/{id}','/api/approval-backfills','/api/approval-backfills/{id}',
      '/api/notifications','/api/notifications/{id}','/api/notifications/{id}/retry','/api/notifications/operations/{key}','/api/notification-settings','/api/notification-templates','/api/notification-templates/{topic}','/api/notification-templates/{topic}/preview',
      '/api/audit/{entityType}/{id}', '/api/health/live', '/api/health/ready', '/api/logout',
      '/api/operations/health', '/api/session', '/api/staff', '/api/staff/{id}/access',
      '/api/buildings', '/api/buildings/{id}', '/api/buildings/{id}/floors', '/api/buildings/{id}/archive',
      '/api/floors', '/api/floors/{id}', '/api/floors/{id}/archive', '/api/floors/{id}/plan', '/api/floors/{id}/rooms', '/api/plan-assets/{id}',
      '/api/room-options', '/api/room-types', '/api/room-types/{id}', '/api/room-types/{id}/archive', '/api/rooms', '/api/rooms/{id}', '/api/rooms/{id}/archive', '/api/rooms/{id}/beds',
      '/api/rooms/{id}/closures/preview', '/api/rooms/{id}/closures', '/api/closures/{id}/cancel',
      '/api/inventory/imports/template', '/api/inventory/imports/preview', '/api/inventory/imports/{batchId}/commit',
      '/api/reservation-drafts/{id}', '/api/reservations', '/api/reservations/{id}', '/api/reservations/{id}/draft',
      '/api/reservations/{id}/allocation/recommend', '/api/reservations/{id}/allocation/preview', '/api/reservations/{id}/allocation/commit',
      '/api/reservations/{id}/cancel', '/api/reservations/{id}/restore', '/api/reservations/{id}/acknowledge-warnings',
      '/api/reservations/{id}/stays/{stayId}/unused', '/api/reservations/{id}/members/{memberId}/blacklist-clearance',
      '/api/walk-ins', '/api/reservation-operations/{operationId}',
      '/api/reservation-operations/{key}/abandon-card',
      '/api/team-categories','/api/team-categories/{id}','/api/team-categories/{id}/archive','/api/reservations/{id}/team-roster',
      '/api/team-roster-imports/template','/api/team-roster-imports/{batchId}','/api/team-roster-imports/{batchId}/commit',
      '/api/reservations/{id}/team-rooms/add/preview','/api/reservations/{id}/team-rooms/add','/api/reservations/{id}/team-rooms/{stayId}/remove',
      '/api/reservations/{id}/team-allocation/recommend','/api/reservations/{id}/team-rooms/recommend',
      '/api/reservations/{id}/stays/check-in', '/api/reservations/{id}/stays/check-out',
      '/api/reservations/{id}/stays/{stayId}/extend/preview', '/api/reservations/{id}/stays/{stayId}/extend',
      '/api/reservations/{id}/stays/{stayId}/move/preview', '/api/reservations/{id}/stays/{stayId}/move',
      '/api/reservations/{id}/stays/{stayId}/manual-cards', '/api/key-cards',
      '/api/key-cards/{cardId}/record-return', '/api/key-cards/{cardId}/record-void', '/api/key-cards/{cardId}/record-lost',
      '/api/stay-settings', '/api/stay-worklist',
      '/api/tasks', '/api/tasks/options', '/api/tasks/{id}', '/api/tasks/{id}/claim', '/api/tasks/{id}/start', '/api/tasks/{id}/complete',
      '/api/tasks/{id}/assign', '/api/tasks/{id}/cancel', '/api/tasks/{id}/operations/{key}', '/api/tasks/operations/{key}',
      '/api/mini/tasks', '/api/mini/tasks/options', '/api/mini/tasks/{id}', '/api/mini/tasks/{id}/claim', '/api/mini/tasks/{id}/start', '/api/mini/tasks/{id}/complete', '/api/mini/tasks/{id}/operations/{key}',
      '/api/mini/tasks/{id}/operations/{key}/abandon',
      '/api/wechat/bindings', '/api/wechat/invitations', '/api/wechat/invitations/{id}/revoke', '/api/wechat/bindings/{id}/revoke', '/api/wechat/operations/{key}',
      '/api/mini/auth/login', '/api/mini/session', '/api/mini/binding', '/api/mini/logout',
    ].sort());
    expect(JSON.stringify(openApiDocument.paths)).not.toContain('/dev/');
  });
  it('IAM-02 derives strict request and response documents directly from zod', () => {
    expect(openApiDocument.components.schemas.StaffRoleMutation).toEqual(jsonSchema(staffRoleMutationSchema));
    expect(openApiDocument.components.schemas.Session).toEqual(jsonSchema(sessionSchema));
    expect(openApiDocument.components.schemas.ApiError).toEqual(jsonSchema(apiErrorSchema));
    expect(openApiDocument.components.schemas.StaffRoleMutation.additionalProperties).toBe(false);
    expect(openApiDocument.paths['/api/staff/{id}/access'].put.requestBody.content['application/json'].schema.$ref)
      .toBe('#/components/schemas/StaffRoleMutation');
    expect(openApiDocument.paths['/api/session'].get.responses['200'].content['application/json'].schema.$ref)
      .toBe('#/components/schemas/Session');
  });
  it('IAM-02 IAM-04 declares current-role authorization and write CSRF/idempotency requirements', () => {
    const operation = openApiDocument.paths['/api/staff/{id}/access'].put;
    expect(operation['x-capability']).toBe('staff.manage');
    expect(operation['x-allowed-roles']).toEqual(['ADMIN']);
    expect(operation.security).toEqual([{ SessionCookie: [], CsrfCookie: [] }]);
    expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/IdempotencyKey' });
    expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/CsrfToken' });
    expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/Origin' });
    const search = openApiDocument.paths['/api/card-batches/search'].post;
    expect(search['x-capability']).toBe('reservations.read');
    expect(search.parameters).toEqual(openApiDocument.paths['/api/card-batches'].post.parameters);
    expect(search.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/CardBatchQuery');
    expect(openApiDocument.components.schemas.CardBatchQuery.additionalProperties).toBe(false);
    expect(search.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/CardBatchList');
    expect(openApiDocument.paths['/api/card-batches'].get.parameters).toContainEqual(expect.objectContaining({ name: 'q', deprecated: true }));
    expect(openApiDocument.paths['/api/health/live'].get.security).toEqual([]);
    expect(openApiDocument.components.securitySchemes.SessionCookie.name).toBe('hms_session');
  });
});

describe('INV-01 INV-02 INV-03 INV-04 INV-05 production inventory OpenAPI', () => {
  it('uses the strict schemas for beds, summaries and import preview without exposing raw facts', () => {
    expect(openApiDocument.components.schemas.UpdateBeds).toEqual(jsonSchema(UpdateBedsSchema));
    expect(openApiDocument.components.schemas.RoomSummary).toEqual(jsonSchema(RoomSummarySchema));
    expect(openApiDocument.components.schemas.RoomOptionsResponse).toEqual(jsonSchema(RoomOptionsResponseSchema));
    const options = openApiDocument.paths['/api/room-options'].get;
    expect(options['x-capability']).toBe('rooms.summary.read');
    expect(options.parameters).toEqual([expect.objectContaining({ name: 'date', in: 'query', required: true, schema: jsonSchema(BusinessDateSchema) })]);
    expect(options.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/RoomOptionsResponse');
    expect(openApiDocument.components.schemas.ImportPreviewResponse).toEqual(jsonSchema(ImportPreviewResponseSchema));
    expect(openApiDocument.paths['/api/floors/{id}/rooms'].get['x-capability']).toBe('rooms.summary.read');
    expect(openApiDocument.paths['/api/rooms/{id}'].get['x-capability']).toBe('rooms.detail.read');
    expect(openApiDocument.paths['/api/inventory/imports/preview'].post['x-capability']).toBe('inventory.manage');
    expect(openApiDocument.paths['/api/rooms/{id}/closures'].post['x-capability']).toBe('rooms.closure.manage');
  });
  it('declares stable version requests, idempotent import confirmation and selected-date room details', () => {
    expect(openApiDocument.paths['/api/rooms/{id}/beds'].put.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/UpdateBeds');
    expect(openApiDocument.paths['/api/inventory/imports/{batchId}/commit'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/ImportCommit');
    expect(openApiDocument.paths['/api/rooms/{id}'].get.parameters).toContainEqual(expect.objectContaining({ name: 'date', in: 'query' }));
    for (const path of Object.values(openApiDocument.paths)) for (const [method, operation] of Object.entries(path)) {
      if (method !== 'post' && method !== 'put' && method !== 'patch') continue;
      const audience = 'x-audience' in operation ? operation['x-audience'] : 'WEB';
      const idempotency = 'x-audience' in operation ? 'UuidIdempotencyKey' : 'IdempotencyKey';
      expect(operation).toHaveProperty('parameters', expect.arrayContaining([{ $ref: `#/components/parameters/${idempotency}` }]));
      if (audience === 'MINIPROGRAM' || audience === 'WEB_AUTH' || audience === 'DEVICE' || audience === 'DEVICE_PAIR') {
        expect(operation.parameters).not.toContainEqual({ $ref: '#/components/parameters/CsrfToken' });
      } else {
        expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/CsrfToken' });
        expect(operation.parameters).toContainEqual({ $ref: '#/components/parameters/Origin' });
      }
    }
  });
});


describe('RES-01 RES-06 RES-07 ALLOC-01 IDC-04 OpenAPI', () => {
  it('exports the exact request/view schemas and keeps the raw protected payload out of documentation', () => {
    expect(openApiDocument.components.schemas.SaveReservationDraft).toEqual(jsonSchema(SaveReservationDraftSchema));
    expect(openApiDocument.components.schemas.DraftResponse).toEqual(jsonSchema(DraftResponseSchema));
    expect(openApiDocument.components.schemas.AllocationPlan).toEqual(jsonSchema(AllocationPlanSchema));
    expect(openApiDocument.components.schemas.OperationReceipt).toEqual(jsonSchema(OperationReceiptSchema));
    expect(openApiDocument.components.schemas).not.toHaveProperty('ProtectedDraftPayload');
    expect(openApiDocument.paths['/api/reservation-drafts/{id}'].put.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/SaveReservationDraft');
    expect(openApiDocument.paths['/api/reservations'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/CreateReservation');
  });
  it('declares safe receipts and conditional per-person blacklist clearance', () => {
    expect(openApiDocument.paths['/api/reservation-operations/{operationId}'].get['x-capability']).toBe('reservations.manage');
    const operation=openApiDocument.paths['/api/reservations/{id}/members/{memberId}/blacklist-clearance'].post;
    expect(operation['x-capability']).toBe('reservations.manage');expect(operation['x-allowed-roles']).toEqual(['ADMIN','FRONT_DESK']);expect(operation.description).toContain('确认命中');
    expect(openApiDocument.paths['/api/reservations/{id}/allocation/preview'].post['x-capability']).toBe('reservations.manage');
    expect(openApiDocument.paths['/api/reservations/{id}/restore'].post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/RestoreReservation');
  });
});

describe('STAY-01 STAY-02 STAY-04 STAY-09 KEY-03 contracts', () => {
  it('reuses exact strict request/response schemas and current capability checks', () => {
    expect(openApiDocument.components.schemas.CheckIn).toEqual(jsonSchema(CheckInSchema));
    expect(openApiDocument.components.schemas.CheckOut).toEqual(jsonSchema(CheckOutSchema));
    expect(openApiDocument.components.schemas.MoveStay).toEqual(jsonSchema(MoveStaySchema));
    expect(openApiDocument.components.schemas.StayOperationResponse).toEqual(jsonSchema(StayOperationResponseSchema));
    expect(openApiDocument.components.schemas.StaySettingsResponse).toEqual(jsonSchema(StaySettingsResponseSchema));
    expect(openApiDocument.paths['/api/reservations/{id}/stays/check-out'].post['x-capability']).toBe('reservations.manage');
    expect(openApiDocument.paths['/api/stay-settings'].put['x-capability']).toBe('stay.settings.manage');
    expect(openApiDocument.paths['/api/stay-settings'].put['x-allowed-roles']).toEqual(['ADMIN']);
    expect(openApiDocument.paths['/api/key-cards'].get['x-capability']).toBe('reservations.read');
  });
});

it('TEAM-02 TEAM-04 TEAM-07 schemas protect upload receipts and separate add-only from full replacement',()=>{
 expect(openApiDocument.paths['/api/team-categories'].post['x-allowed-roles']).toEqual(['ADMIN']);
 expect(openApiDocument.paths['/api/reservations/{id}/team-rooms/add'].post.description).toContain('原');
 expect(JSON.stringify(openApiDocument.components.schemas.TeamRosterImportPreviewResponse)).not.toContain('contentBase64');
});

it('OPS-04 IAM-02 requires operational status and outbox counts in the shared OpenAPI response', () => {
  const healthy = { operations: {
    backup: { lastSucceededAt: null, lastAttemptAt: null, lastState: null, due: true },
    restore: { lastSucceededAt: null, lastAttemptAt: null, lastState: null, due: true },
    alerts: ['BACKUP_MISSING', 'RESTORE_MISSING'], automaticDeletionEnabled: false, recoveryRequired: false,
  }, outbox: [] };
  expect(operationsHealthSchema.parse(healthy)).toEqual(healthy);
  expect(operationsHealthSchema.safeParse({ outbox: [] }).success).toBe(false);
  expect(operationsHealthSchema.safeParse({ ...healthy, outbox: [{ state: 'PENDING', count: -1 }] }).success).toBe(false);
  expect(openApiDocument.components.schemas.OperationsHealth).toEqual(jsonSchema(operationsHealthSchema));
  expect(openApiDocument.paths['/api/operations/health'].get['x-capability']).toBe('audit.read');
});
