import { describe, expect, it } from 'vitest';
import { invitationTime } from './invitation-time';

describe('HK-02 invitation absolute deadline', () => {
  const invitation = { state: 'ACTIVE' as const, expiresAt: '2026-10-03T06:10:00Z' };
  it('restores remaining time from expiresAt instead of restarting a ten-minute counter', () => {
    expect(invitationTime(invitation, Date.parse('2026-10-03T06:00:00Z'))).toEqual({ state: 'ACTIVE', remaining: '10:00', expired: false });
    expect(invitationTime(invitation, Date.parse('2026-10-03T06:08:59Z'))).toEqual({ state: 'ACTIVE', remaining: '01:01', expired: false });
  });
  it('expires at the exact deadline and never shows a negative countdown', () => {
    expect(invitationTime(invitation, Date.parse('2026-10-03T06:09:59.999Z'))).toEqual({ state: 'ACTIVE', remaining: '00:01', expired: false });
    for (const now of ['2026-10-03T06:10:00Z', '2026-10-04T06:10:00Z']) {
      expect(invitationTime(invitation, Date.parse(now))).toEqual({ state: 'EXPIRED', remaining: '00:00', expired: true });
    }
  });
  it('server terminal state cannot become active due to a slow browser clock', () => {
    for (const state of ['EXPIRED', 'CONSUMED', 'REVOKED'] as const) {
      expect(invitationTime({ ...invitation, state }, Date.parse('2026-10-03T06:00:00Z'))).toEqual({ state, remaining: '00:00', expired: state === 'EXPIRED' });
    }
  });
});
