import { expect, it } from 'vitest';
import { projectAuditDetails } from './audit-projection.js';
it('OPS-01 IDC-04 audit projection keeps exact changes but never copies arbitrary text, key material or disguised values', () => {
 const id = '00000000-0000-4000-8000-000000000001';
 expect(projectAuditDetails({ before: { enabled: true, roles: ['FRONT_DESK'] }, after: { enabled: false, roles: [] }, personId: id })).toEqual({ before: { enabled: true, roles: ['FRONT_DESK'] }, after: { enabled: false, roles: [] }, personId: id });
 for (const data of [{ reason: 'synthetic-private-passport' }, { status: 'synthetic-private-passport' }, { personId: 'synthetic-private-passport' }, { roles: ['synthetic-private-passport'] }, { before: { ciphertext: 'synthetic-private-passport' } }, { count: 13800000000 }]) {
  const result = JSON.stringify(projectAuditDetails(data)); expect(result).not.toContain('synthetic-private-passport'); expect(result).not.toContain('13800000000'); expect(result).toContain('privateDetailsOmitted');
 }
});
it('OPS-01 real stay, cleaning and device enum values and exact relationship IDs remain visible', () => {
 const id='00000000-0000-4000-8000-000000000001';
 for(const state of ['CHECKED_OUT','MOVED','IN_PROGRESS','SUCCEEDED','PARTIALLY_CANCELLED','RETURNED','REVOKED','LOST','CLAIMED'])expect(projectAuditDetails({state})).toEqual({state});
 expect(projectAuditDetails({issueKind:'COPY',kind:'DISABLE',memberIds:[id],createdStayIds:[id],replacedStayIds:[id],restoredStayIds:[id],restoredOccupantIds:[id],addedStayIds:[id],cardId:id,dateChanged:true,beforeDuring:{from:'2099-01-01',to:'2099-01-02'},afterDuring:{from:'2099-01-02',to:'2099-01-03'}})).toEqual({issueKind:'COPY',kind:'DISABLE',memberIds:[id],createdStayIds:[id],replacedStayIds:[id],restoredStayIds:[id],restoredOccupantIds:[id],addedStayIds:[id],cardId:id,dateChanged:true,beforeDuring:{from:'2099-01-01',to:'2099-01-02'},afterDuring:{from:'2099-01-02',to:'2099-01-03'}});
});

it('OPS-01 preserves the recorded reservation version and only exact system order references',()=>{
 const id='20fdf2fd-1067-48fc-bf72-b19663169562',reference='XH-'+id;
 expect(projectAuditDetails({reservationId:id,reservationVersion:1,reference})).toEqual({reservationId:id,reservationVersion:1,reference});
 for(const invalid of ['synthetic-private-passport',13800000000,-1,1.5])expect(projectAuditDetails({reservationVersion:invalid})).toEqual({privateDetailsOmitted:true});
 for(const invalid of ['synthetic-private-passport',reference+' private',id,'XH-13800000000','XH-'+id.toUpperCase()])expect(projectAuditDetails({reference:invalid})).toEqual({privateDetailsOmitted:true});
});
it('OPS-01 IDC-04 omits private audit fields instead of republishing masked historical text',()=>{
 expect(projectAuditDetails({phone:'19663169562',identityNumber:'SYNTHPASSPORTA001',remarks:'synthetic-private-remarks'})).toEqual({privateDetailsOmitted:true});
});
