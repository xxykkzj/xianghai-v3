import { z } from 'zod';

export const ROLES = ['FRONT_DESK', 'HOUSEKEEPING', 'ADMIN'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;
export const CAPABILITIES = [
  'people.read', 'people.manage', 'people.identity.read', 'people.export', 'people.settings.manage', 'blacklist.manage',
  'session.read', 'staff.read', 'staff.manage', 'audit.read', 'rooms.summary.read', 'rooms.detail.read', 'rooms.closure.manage', 'inventory.manage',
  'reservations.read', 'reservations.manage', 'blacklist.clearance', 'stay.settings.manage', 'team.categories.manage',
  'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete', 'tasks.manage', 'tasks.maintenance.complete', 'wechat.bindings.manage',
  'devices.read', 'devices.manage', 'devices.commands',
  'approvals.read', 'approvals.manage', 'approval.mappings.manage', 'approval.backfill.manage', 'notifications.manage', 'reports.read', 'reports.export',
] as const;
export const capabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof capabilitySchema>;
export const MINI_CAPABILITIES = ['session.read', 'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete'] as const satisfies readonly Capability[];
export type MiniCapability = (typeof MINI_CAPABILITIES)[number];

/** UI helper only. The API reauthenticates the current staff roles and audience on every request. */
export function capabilitiesForRoles(roles: readonly Role[]): Capability[] {
  const validRoles = z.array(roleSchema).parse(roles);
  if (validRoles.includes('ADMIN')) return [...CAPABILITIES];
  if (validRoles.includes('FRONT_DESK')) return [
    'people.read', 'people.manage', 'devices.read', 'devices.commands', 'approvals.read', 'approvals.manage', 'reports.read', 'reports.export', 'session.read', 'rooms.summary.read', 'rooms.detail.read', 'rooms.closure.manage', 'reservations.read', 'reservations.manage',
    'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete', 'tasks.manage', 'tasks.maintenance.complete',
  ];
  return validRoles.includes('HOUSEKEEPING') ? ['session.read', 'rooms.summary.read', 'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete'] : ['session.read'];
}
export function miniCapabilitiesForRoles(roles: readonly Role[]): MiniCapability[] {
  const current = new Set(capabilitiesForRoles(roles));
  return MINI_CAPABILITIES.filter(capability => current.has(capability));
}
