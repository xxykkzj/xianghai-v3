import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TaskCompleteSchema, TaskResponseSchema, TaskOperationReceiptSchema, MiniLoginResponseSchema, MiniSessionResponseSchema, WechatOperationReceiptSchema } from '../src/index.js';
import { openApiDocument } from '../src/openapi.js';
const jsonSchema = (schema: z.ZodType) => { const value = z.toJSONSchema(schema, { target: 'draft-2020-12' }); delete value.$schema; return value; };

describe('HK-02 HK-03 HK-05 HK-06 IAM-03 audience-separated OpenAPI', () => {
  it('HK-03 derives task requests, responses and safe receipts directly from their strict schemas', () => {
    expect(openApiDocument.components.schemas.TaskComplete).toEqual(jsonSchema(TaskCompleteSchema));
    expect(openApiDocument.components.schemas.TaskResponse).toEqual(jsonSchema(TaskResponseSchema));
    expect(openApiDocument.components.schemas.TaskOperationReceipt).toEqual(jsonSchema(TaskOperationReceiptSchema));
    expect(openApiDocument.paths['/api/tasks/operations/{key}'].get['x-capability']).toBe('tasks.manage');
    expect(openApiDocument.paths['/api/tasks/{id}/operations/{key}'].get['x-capability']).toBe('tasks.read');
  });
  it('HK-06 IAM-03 documents bearer-only mini task routes and excludes create, assignment, repair and cancellation routes', () => {
    const read = openApiDocument.paths['/api/mini/tasks'].get;
    expect(read.security).toEqual([{ MiniBearer: [] }]); expect(read['x-audience']).toBe('MINIPROGRAM');
    const complete = openApiDocument.paths['/api/mini/tasks/{id}/complete'].post;
    expect(complete.parameters).toContainEqual({ $ref: '#/components/parameters/UuidIdempotencyKey' });
    expect(complete.parameters).not.toContainEqual({ $ref: '#/components/parameters/CsrfToken' });
    expect(complete.responses['409'].content['application/json'].schema.$ref).toBe('#/components/schemas/TaskError');
    expect(complete['x-task-type-capabilities']).toEqual({ CLEANING: 'tasks.cleaning.complete', INSPECTION: 'tasks.inspection.complete' });
    expect(openApiDocument.paths['/api/mini/tasks']).not.toHaveProperty('post');
    expect(openApiDocument.paths).not.toHaveProperty('/api/mini/tasks/{id}/assign');
    expect(openApiDocument.paths).not.toHaveProperty('/api/mini/tasks/{id}/cancel');
    expect(openApiDocument.paths['/api/tasks'].post.parameters).toContainEqual({ $ref: '#/components/parameters/CsrfToken' });
  });
  it('HK-02 exports first-response credentials separately from metadata-only recovery', () => {
    expect(openApiDocument.components.schemas.MiniLoginResponse).toEqual(jsonSchema(MiniLoginResponseSchema));
    expect(openApiDocument.components.schemas.MiniSessionResponse).toEqual(jsonSchema(MiniSessionResponseSchema));
    expect(openApiDocument.components.schemas.WechatOperationReceipt).toEqual(jsonSchema(WechatOperationReceiptSchema));
    expect(openApiDocument.paths['/api/mini/auth/login'].post.security).toEqual([]);
    expect(openApiDocument.paths['/api/mini/auth/login'].post.responses).toHaveProperty('201');
    expect(openApiDocument.paths['/api/mini/auth/login'].post.responses).toHaveProperty('200');
    expect(openApiDocument.paths['/api/wechat/invitations'].post['x-allowed-roles']).toEqual(['ADMIN']);
    expect(openApiDocument.paths['/api/wechat/invitations'].post.description).toContain('首次');
    expect(openApiDocument.paths['/api/wechat/operations/{key}'].get['x-capability']).toBe('wechat.bindings.manage');
    expect(JSON.stringify(openApiDocument.components.schemas.MiniSessionResponse)).not.toContain('openid');
  });
});
