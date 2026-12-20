import { describe, expect, it } from 'vitest';
import {
  MINI_CAPABILITIES, MINI_REAUTHENTICATE_MESSAGE, miniCapabilitiesForRoles,
  MiniLoginRequestSchema, MiniLoginResponseSchema, MiniSessionSchema, MiniSessionResponseSchema,
  MiniBindRequestSchema, MiniBindResponseSchema, CreateWechatInvitationSchema,
  WechatInvitationResponseSchema, WechatInvitationMetadataResponseSchema, WechatBindingsResponseSchema,
  WechatInvitationsResponseSchema, WechatOperationReceiptSchema, RevokeWechatInvitationSchema, RevokeWechatBindingSchema,
} from '../src/index.js';
const id = '10000000-0000-4000-8000-000000000001';
const staff = { id, name: '合成员工' };
const expiresAt = '2026-10-03T08:00:00Z';
const session = { scope: 'MINIPROGRAM', staff: { ...staff, status: 'ACTIVE' }, bindingId: id, capabilities: ['session.read', 'tasks.read'], expiresAt };
const invitation = { id, staff, createdAt: '2026-10-02T08:00:00Z', expiresAt, state: 'ACTIVE' };
const binding = { id, version: 1, staff, createdAt: '2026-10-02T08:00:00Z', revokedAt: null };

describe('HK-02 IAM-03 scoped mini authentication', () => {
  it('HK-06 IAM-02 intersects every role with exactly the mini allowlist, including administrators', () => {
    expect(MINI_CAPABILITIES).toEqual(['session.read', 'tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete']);
    expect(miniCapabilitiesForRoles(['ADMIN'])).toEqual(MINI_CAPABILITIES);
    expect(miniCapabilitiesForRoles([])).toEqual(['session.read']);
    expect(() => miniCapabilitiesForRoles(['ROOT' as 'ADMIN'])).toThrow();
    for (const forbidden of ['tasks.manage', 'tasks.maintenance.complete', 'reservations.read', 'wechat.bindings.manage']) {
      expect(MiniSessionSchema.safeParse({ ...session, capabilities: ['session.read', forbidden] }).success).toBe(false);
    }
  });
  it('IAM-03 allows credentials only in initial login responses, never the session response', () => {
    const unbound = { state: 'UNBOUND', token: 'a'.repeat(64), expiresAt };
    expect(MiniLoginResponseSchema.parse(unbound)).toEqual(unbound);
    expect(MiniLoginResponseSchema.safeParse({ state: 'BOUND', token: 'b'.repeat(64), expiresAt, session }).success).toBe(true);
    expect(MiniLoginResponseSchema.safeParse({ ...unbound, token: 'opaque-too-short' }).success).toBe(false);
    expect(MiniLoginResponseSchema.safeParse({ ...unbound, session }).success).toBe(false);
    expect(MiniSessionResponseSchema.parse({ session })).toEqual({ session });
    expect(MiniSessionResponseSchema.safeParse({ session, token: 'a'.repeat(64) }).success).toBe(false);
    for (const field of ['openid', 'session_key', 'roles', 'csrfToken']) expect(MiniSessionSchema.safeParse({ ...session, [field]: 'private' }).success).toBe(false);
  });
  it('HK-02 repeated login requires a new exchange rather than replaying a reusable secret', () => {
    expect(MiniLoginResponseSchema.parse({ state: 'REAUTHENTICATE', message: MINI_REAUTHENTICATE_MESSAGE })).toEqual({ state: 'REAUTHENTICATE', message: MINI_REAUTHENTICATE_MESSAGE });
    expect(MiniLoginResponseSchema.safeParse({ state: 'REAUTHENTICATE', message: MINI_REAUTHENTICATE_MESSAGE, token: 'a'.repeat(64) }).success).toBe(false);
    expect(MiniLoginResponseSchema.safeParse({ state: 'REAUTHENTICATE', message: 'unexpected raw provider message' }).success).toBe(false);
    expect(MiniLoginRequestSchema.parse({ code: 'synthetic-code' })).toEqual({ code: 'synthetic-code' });
    expect(MiniLoginRequestSchema.safeParse({ code: 'x'.repeat(513) }).success).toBe(false);
    expect(MiniLoginRequestSchema.safeParse({ code: 'x', openid: 'forged' }).success).toBe(false);
  });
  it('HK-02 binding and revocation requests cannot choose staff roles or replace tokens', () => {
    expect(MiniBindRequestSchema.parse({ invitationCode: 'a'.repeat(43) })).toEqual({ invitationCode: 'a'.repeat(43) });
    expect(MiniBindRequestSchema.safeParse({ invitationCode: 'a'.repeat(43), staffId: id }).success).toBe(false);
    expect(MiniBindResponseSchema.parse({ bound: true, bindingId: id, staff })).toEqual({ bound: true, bindingId: id, staff });
    expect(MiniBindResponseSchema.safeParse({ bound: true, bindingId: id, staff, token: 'a'.repeat(64) }).success).toBe(false);
    expect(CreateWechatInvitationSchema.parse({ staffId: id })).toEqual({ staffId: id });
    expect(CreateWechatInvitationSchema.safeParse({ staffId: id, roles: ['ADMIN'] }).success).toBe(false);
    expect(RevokeWechatInvitationSchema.safeParse({ confirmed: false }).success).toBe(false);
    expect(RevokeWechatBindingSchema.parse({ expectedVersion: 1, confirmed: true })).toEqual({ expectedVersion: 1, confirmed: true });
  });
  it('HK-02 lists only bounded safe binding/invitation metadata', () => {
    expect(WechatBindingsResponseSchema.parse({ bindings: [binding] }).bindings).toHaveLength(1);
    expect(WechatInvitationsResponseSchema.parse({ invitations: [invitation] }).invitations).toHaveLength(1);
    expect(WechatBindingsResponseSchema.safeParse({ bindings: [{ ...binding, openidHash: 'private' }] }).success).toBe(false);
    expect(WechatInvitationsResponseSchema.safeParse({ invitations: Array.from({ length: 101 }, () => invitation) }).success).toBe(false);
  });
  it('HK-02 M0-N1 invitation receipts never replay a first-response-only invitation code', () => {
    const initial = { invitation, code: 'a'.repeat(43), codeAvailable: true };
    const safe = { invitation, code: null, codeAvailable: false };
    expect(WechatInvitationResponseSchema.parse(initial)).toEqual(initial);
    expect(WechatInvitationResponseSchema.parse(safe)).toEqual(safe);
    expect(WechatInvitationResponseSchema.safeParse({ ...initial, codeAvailable: false }).success).toBe(false);
    expect(WechatOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 201, body: initial }).success).toBe(false);
    expect(WechatOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 201, body: safe }).success).toBe(true);
    expect(WechatOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 200, body: WechatInvitationMetadataResponseSchema.parse({ invitation }) }).success).toBe(true);
    expect(WechatOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 200, body: { binding } }).success).toBe(true);
  });
});
