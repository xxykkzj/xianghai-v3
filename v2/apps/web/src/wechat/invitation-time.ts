import type { WechatInvitation } from '@hms/contracts';

export function invitationTime(invitation: Pick<WechatInvitation, 'state' | 'expiresAt'>, now: number) {
  const seconds = invitation.state === 'ACTIVE' ? Math.max(0, Math.ceil((Date.parse(invitation.expiresAt) - now) / 1000)) : 0;
  const state = invitation.state === 'ACTIVE' && seconds === 0 ? 'EXPIRED' : invitation.state;
  return { state, expired: state === 'EXPIRED', remaining: `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` };
}
