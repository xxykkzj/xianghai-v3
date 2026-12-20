import { expect, it } from 'vitest';
import { openApiDocument } from '../src/openapi.js';
it('[IAM-01][APR-01][APR-04][NTF-01] documents scoped approval/notification endpoints and credential-only public login',()=>{
 expect(openApiDocument.paths).toHaveProperty('/api/approvals');
 expect(openApiDocument.paths).toHaveProperty('/api/auth/dingtalk/exchange');
 expect(openApiDocument.paths).toHaveProperty('/api/notifications/operations/{key}');
 expect(openApiDocument.components.schemas).toHaveProperty('ApprovalError');
 expect(openApiDocument.components.schemas).not.toHaveProperty('ProtectedApprovalPayload');
});
it('[APR-04][NTF-02][IAM-01] approval/notification error refs are safe and public login has no inherited session-CSRF dependency',()=>{
 const paths=openApiDocument.paths;
 expect(paths['/api/approvals/{id}/retry'].post.responses['409']).toMatchObject({content:{'application/json':{schema:{$ref:'#/components/schemas/ApprovalError'}}}});
 expect(paths['/api/notifications/{id}/retry'].post.responses['409']).toMatchObject({content:{'application/json':{schema:{$ref:'#/components/schemas/NotificationError'}}}});
 expect(paths['/api/auth/dingtalk/exchange'].post.parameters).toContainEqual({$ref:'#/components/parameters/Origin'});
 expect(paths['/api/auth/dingtalk/exchange'].post.parameters).not.toContainEqual({$ref:'#/components/parameters/CsrfToken'});
 expect(paths['/api/approvals/{id}/create-reservation'].post.parameters).toContainEqual({$ref:'#/components/parameters/CsrfToken'});
 const doc=JSON.stringify(openApiDocument);
 for(const match of doc.matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g))expect(Object.hasOwn(openApiDocument.components.schemas,match[1]!)).toBe(true);
});

it('[APR-04][APR-08][NTF-02] documents actual async success codes, idempotent existing results and state-filtered pagination',()=>{
 const paths=openApiDocument.paths;
 expect(paths['/api/auth/dingtalk/challenges'].post.responses).not.toHaveProperty('200');
 expect(paths['/api/approvals/{id}/retry'].post.responses).toHaveProperty('202');
 expect(paths['/api/approval-backfills'].post.responses).toHaveProperty('202');
 expect(paths['/api/approvals/{id}/correction-drafts'].post.responses).toHaveProperty('200');
 expect(paths['/api/approvals/{id}/create-reservation'].post.responses).toHaveProperty('200');
 expect(paths['/api/notifications/{id}/retry'].post.responses).toHaveProperty('200');
 expect(paths['/api/notifications'].get.parameters).toContainEqual({name:'state',in:'query',required:false,schema:{type:'string',enum:['PENDING','SENT','FAILED','UNKNOWN','SKIPPED']}});
});
