import { randomBytes } from 'node:crypto';
import type { DingTalkFlow } from '@hms/contracts';
import { VerifiedEmployeeSchema, type DingTalkIdentityProvider, type VerifiedEmployee } from '@hms/contracts/server';
/** Synthetic single-use identity codes. */
export function createDingTalkIdentitySimulator() {
 const codes = new Map<string, { scopeId: string; flow: DingTalkFlow; identity: VerifiedEmployee }>(); let calls = 0;
 const exchange = async (scopeId: string, code: string, flow: DingTalkFlow) => {
  calls++; const value = codes.get(code); codes.delete(code);
  if (!value || value.scopeId !== scopeId || value.flow !== flow) throw new Error('SYNTHETIC_DINGTALK_CODE_INVALID');
  return { ...value.identity };
 };
 const provider: DingTalkIdentityProvider = {
  exchangeH5SilentCode: input => exchange(input.scopeId, input.code, 'H5_SILENT'),
  exchangePcOAuthCode: input => exchange(input.scopeId, input.code, 'PC_OAUTH'),
 };
 return { provider, calls: () => calls, issue(scopeId: string, flow: DingTalkFlow, identity: VerifiedEmployee) {
  if (codes.size >= 10000) throw new Error('SYNTHETIC_DINGTALK_CAPACITY');
  const code = 'synthetic-' + randomBytes(24).toString('hex');
  codes.set(code, { scopeId, flow, identity: VerifiedEmployeeSchema.parse(identity) }); return { code };
 } };
}
