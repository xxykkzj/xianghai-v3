import { describe, expect, it } from 'vitest';
import {
  ROLES, capabilitiesForRoles, createApiError, apiErrorSchema,
  sessionSchema, staffRoleMutationSchema, staffListSchema,
} from '../src/index.js';
import { reportPaths } from '../src/openapi-reports.js';

describe('IAM-02 shared capabilities and contracts', () => {
  it('grants an unassigned employee only access to their own session', () => {
    expect(capabilitiesForRoles([])).toEqual(['session.read']);
    expect(capabilitiesForRoles(['HOUSEKEEPING'])).toEqual(['session.read', 'rooms.summary.read', 'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete']);
    expect(capabilitiesForRoles(['FRONT_DESK'])).toEqual(['people.read', 'people.manage', 'devices.read', 'devices.commands', 'approvals.read', 'approvals.manage', 'reports.read', 'reports.export', 'session.read', 'rooms.summary.read', 'rooms.detail.read', 'rooms.closure.manage', 'reservations.read', 'reservations.manage', 'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete', 'tasks.manage', 'tasks.maintenance.complete']);
    expect(capabilitiesForRoles(['ADMIN'])).toEqual([
      'people.read', 'people.manage', 'people.identity.read', 'people.export', 'people.settings.manage', 'blacklist.manage',
      'session.read', 'staff.read', 'staff.manage', 'audit.read', 'rooms.summary.read', 'rooms.detail.read', 'rooms.closure.manage', 'inventory.manage', 'reservations.read', 'reservations.manage', 'blacklist.clearance', 'stay.settings.manage', 'team.categories.manage',
      'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete', 'tasks.manage', 'tasks.maintenance.complete', 'wechat.bindings.manage',
      'devices.read', 'devices.manage', 'devices.commands', 'approvals.read', 'approvals.manage', 'approval.mappings.manage', 'approval.backfill.manage', 'notifications.manage', 'reports.read', 'reports.export',
    ]);
    expect(ROLES).toEqual(['FRONT_DESK', 'HOUSEKEEPING', 'ADMIN']);
  });
  it('does not grant capabilities to unknown runtime role values', () => {
    expect(() => capabilitiesForRoles(['admin' as 'ADMIN'])).toThrow();
  });
  it('rejects role mutation mass assignment, duplicates and path identifiers in the body', () => {
    expect(staffRoleMutationSchema.parse({ roles: [], enabled: false })).toEqual({ roles: [], enabled: false });
    for (const value of [
      { roles: ['ADMIN', 'ADMIN'], enabled: true },
      { roles: ['SUPER_ADMIN'], enabled: true },
      { roles: ['ADMIN'], enabled: 'true' },
      { roles: ['ADMIN'], enabled: true, staffId: 'someone-else' },
      { roles: ['ADMIN'], enabled: true, capabilities: ['audit.read'] },
    ]) expect(staffRoleMutationSchema.safeParse(value).success).toBe(false);
  });
  it('allows a session DTO without exposing internal tokens or third-party identifiers', () => {
    const dto = { staff: { id: 'synthetic-staff', name: '合成员工', status: 'ACTIVE' },
      roles: [], capabilities: ['session.read'], csrfToken: 'c'.repeat(64) };
    expect(sessionSchema.parse(dto)).toEqual(dto);
    expect(sessionSchema.safeParse({ ...dto, sessionToken: 'secret' }).success).toBe(false);
    expect(sessionSchema.safeParse({ ...dto, staff: { ...dto.staff, openid: 'secret' } }).success).toBe(false);
    expect(staffListSchema.parse({ staff: [{ id: 'synthetic-staff', name: '合成员工', enabled: true, roles: [] }] }).staff).toHaveLength(1);
  });
});

describe('OPS-04 structured Chinese errors', () => {
  it('returns a stable code, actionable explanation and request identifier', () => {
    expect(createApiError('FORBIDDEN', 'synthetic-request')).toEqual({
      code: 'FORBIDDEN', message: '当前岗位没有执行此操作的权限，请联系住宿管理员。', requestId: 'synthetic-request',
    });
    expect(apiErrorSchema.safeParse(createApiError('OUTCOME_UNKNOWN', 'request-2')).success).toBe(true);
    expect(apiErrorSchema.safeParse({ code: 'FORBIDDEN', message: '', requestId: 'request-3' }).success).toBe(false);
  });
});

it('IAM-02 RPT-03: report declarations permit safe statistics export for front desk and administrators', () => {
  for (const route of [reportPaths['/api/reports/dashboard'].get, reportPaths['/api/reports/usage'].get]) {
    expect(route['x-capability']).toBe('reports.read');
    expect(route['x-allowed-roles']).toEqual(['ADMIN', 'FRONT_DESK']);
  }
  for (const route of [reportPaths['/api/reports/exports'].post, reportPaths['/api/reports/operations/{key}'].get, reportPaths['/api/reports/exports/{key}/file'].get]) {
    expect(route['x-capability']).toBe('reports.export');
    expect(route['x-allowed-roles']).toEqual(['ADMIN', 'FRONT_DESK']);
  }
});
