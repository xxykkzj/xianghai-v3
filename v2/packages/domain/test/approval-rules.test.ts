import { describe, expect, it } from 'vitest';
import { approvalStayRange, checkDeclaredDuration, cnIdentityGender, reduceApprovalFacts } from '../src/approvals.js';
import { renderNotificationTemplate, aggregateNotificationState, canRetryNotification } from '../src/notification-template.js';
describe('M6 approval pure rules',()=>{
 it('[APR-03] last night is inclusive while inventory end is exclusive, including leap days and year rollover',()=>{
  expect(approvalStayRange('2026-10-01','2026-10-02')).toEqual({during:{from:'2026-10-01',to:'2026-10-03'},nights:2});
  expect(approvalStayRange('2024-02-28','2024-02-29')).toEqual({during:{from:'2024-02-28',to:'2024-03-01'},nights:2});
  expect(approvalStayRange('2026-12-31','2026-12-31')).toEqual({during:{from:'2026-12-31',to:'2027-01-01'},nights:1});
  expect(()=>approvalStayRange('2026-02-29','2026-03-01')).toThrow();
  expect(()=>approvalStayRange('2026-10-02','2026-10-01')).toThrow();
  expect(()=>approvalStayRange('9999-12-31','9999-12-31')).toThrow();
 });
 it('[APR-03] absent, malformed and inconsistent duration never blocks valid dates',()=>{
  for(const [input,code] of [[null,'DURATION_MISSING'],['bad','DURATION_INVALID'],[1,'DURATION_MISMATCH']] as const){
   expect(checkDeclaredDuration(input,2)).toEqual([expect.objectContaining({code,severity:'WARNING',blocks:'NONE'})]);
  }
  expect(checkDeclaredDuration('2',2)).toEqual([]);
 });
 it('[APR-04] only a validated CN identity supplies an independent gender check',()=>{
  expect(cnIdentityGender({type:'PASSPORT',number:'SYNTH0001'})).toBeNull();
  expect(()=>cnIdentityGender({type:'CN_ID',number:'9'.repeat(18)})).toThrow();
 });
 it('[APR-07][APR-08] revocation tombstones survive late agreement and created orders remain linked',()=>{
  const revoked=reduceApprovalFacts({processingState:'RECEIVED',source:{state:'RUNNING',revokedAt:null},reservationId:null},{action:'REVOKE',occurredAt:'2026-10-03T01:00:00Z'});
  expect(reduceApprovalFacts(revoked,{action:'AGREE',occurredAt:'2026-10-03T00:00:00Z'})).toEqual(revoked);
  const created=reduceApprovalFacts({processingState:'CREATED',source:{state:'AGREED',revokedAt:null},reservationId:'known-order'},{action:'REVOKE',occurredAt:'2026-10-03T01:00:00Z'});
  expect(created).toMatchObject({processingState:'CREATED',reservationId:'known-order',source:{state:'REVOKED'}});
 });
});
describe('M6 safe work notifications',()=>{
 it('[NTF-01][IDC-04] templates use fixed safe variables and reject raw identity, phone and external URLs',()=>{
  expect(renderNotificationTemplate('订单{{reservationReference}}：{{status}}',{reservationReference:'SYNTH-1',status:'待处理'})).toBe('订单SYNTH-1：待处理');
  expect(()=>renderNotificationTemplate('{{document}}',{})).toThrow();
  expect(()=>renderNotificationTemplate('{{maskedPhone}}',{maskedPhone:'19900000000'})).toThrow();
  expect(()=>renderNotificationTemplate('{{internalLink}}',{internalLink:'https://other.invalid/secret'})).toThrow();
 });
 it('[NTF-02] accepted is pending, unread delivered is success, UNKNOWN forbids retry and no topic is skipped',()=>{
  expect(aggregateNotificationState(['SUCCEEDED','PENDING'])).toBe('PENDING');
  expect(aggregateNotificationState(['SUCCEEDED','UNKNOWN'])).toBe('UNKNOWN');
  expect(aggregateNotificationState(['SUCCEEDED','FAILED'])).toBe('FAILED');
  expect(aggregateNotificationState(['SUCCEEDED'])).toBe('SENT');
  expect(aggregateNotificationState([])).toBe('FAILED');
  expect(canRetryNotification('UNKNOWN')).toBe(false);
  expect(canRetryNotification('FAILED')).toBe(true);
 });
});
it('[APR-04] checks independently known male/female synthetic GB 11643 sequence parity',()=>{
 expect(cnIdentityGender({type:'CN_ID',number:['999999','20000101','001','1'].join('')})).toBe('MALE');
 expect(cnIdentityGender({type:'CN_ID',number:['999999','20000101','002','X'].join('')})).toBe('FEMALE');
});

it('[APR-01][APR-03] instance finalAction overrides event hints while progress stays waiting and refusal terminates',()=>{
 const initial={processingState:'RECEIVED' as const,source:{state:'UNKNOWN' as const,revokedAt:null},reservationId:null};
 const hint=reduceApprovalFacts(initial,{action:'AGREE',occurredAt:'2026-10-03T00:00:00Z'});
 expect(hint.source.state).toBe('RUNNING');
 const stale={...initial,source:{state:'AGREED' as const,revokedAt:null}};
 for(const action of ['START','OTHER'] as const)expect(reduceApprovalFacts(stale,{action,occurredAt:'2026-10-03T00:00:00Z'},'INSTANCE')).toMatchObject({source:{state:'RUNNING'},processingState:'RECEIVED'});
 expect(reduceApprovalFacts(stale,{action:'REFUSE',occurredAt:'2026-10-03T00:00:00Z'},'INSTANCE')).toMatchObject({source:{state:'REFUSED'},processingState:'IGNORED'});
 const revoked=reduceApprovalFacts(initial,{action:'REVOKE',occurredAt:'2026-10-03T00:00:00Z'});
 expect(reduceApprovalFacts(revoked,{action:'AGREE',occurredAt:'2026-10-03T01:00:00Z'},'INSTANCE')).toEqual(revoked);
});

it('[APR-03][APR-08] new transport hints suspend an uncreated agreement until instance details are checked again',()=>{
 const prior={processingState:'NEEDS_ACTION' as const,source:{state:'AGREED' as const,revokedAt:null},reservationId:null};
 for(const action of ['START','OTHER','AGREE','REFUSE'] as const)expect(reduceApprovalFacts(prior,{action,occurredAt:'2026-10-03T02:00:00Z'}).source.state).toBe('RUNNING');
 const created={...prior,processingState:'CREATED' as const,reservationId:'known-order'};
 expect(reduceApprovalFacts(created,{action:'REFUSE',occurredAt:'2026-10-03T02:00:00Z'})).toEqual(created);
});
