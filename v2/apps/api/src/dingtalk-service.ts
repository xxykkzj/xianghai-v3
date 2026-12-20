import { createHmac } from 'node:crypto';
import { VerifiedEmployeeSchema, type DingTalkIdentityProvider } from '@hms/contracts/server';
import { DingTalkConfigSchema, type DingTalkFlow } from '@hms/contracts';
import { ApiFailure } from './errors.js';
export interface DingTalkConfiguration {
 scopeId: string; corpId: string; clientId: string; environment: 'SYNTHETIC' | 'CONFIGURED';
 fingerprintKey: Uint8Array; provider: DingTalkIdentityProvider;
}
export function dingtalkServices(config: DingTalkConfiguration | undefined, origin: string) {
 if (!config) return undefined;
 if (![config.scopeId, config.corpId, config.clientId].every(v => typeof v === 'string' && v.length >= 1 && v.length <= 200 && !/[\s\u0000-\u001f]/u.test(v))
  || config.fingerprintKey.byteLength !== 32 || !['SYNTHETIC','CONFIGURED'].includes(config.environment)) throw new Error('DINGTALK_CONFIG_INVALID');
 const key = Buffer.from(config.fingerprintKey); const redirectUri = origin + '/auth/dingtalk/callback';
 const exposed = DingTalkConfigSchema.parse({ configured: true, environment: config.environment, flows: ['H5_SILENT','PC_OAUTH'], corpId: config.corpId, clientId: config.clientId, redirectUri });
 return { scopeId: config.scopeId, corpId: config.corpId, redirectUri, exposed,
  fingerprint: (flow: DingTalkFlow, code: string) => createHmac('sha256', key).update(JSON.stringify([config.scopeId, flow, code])).digest('hex'),
  authorizationUrl(state: string) {
   if (config.environment === 'SYNTHETIC') return null;
   const url = new URL('https://login.dingtalk.com/oauth2/auth');
   url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, state, response_type: 'code', prompt: 'consent', scope: 'openid corpid' }).toString();
   return url.href;
  },
  async exchange(flow: DingTalkFlow, code: string) {
   let timer: ReturnType<typeof setTimeout> | undefined;
   try {
    const call = flow === 'H5_SILENT' ? config.provider.exchangeH5SilentCode({ scopeId: config.scopeId, code })
      : config.provider.exchangePcOAuthCode({ scopeId: config.scopeId, code, redirectUri });
    const value = await Promise.race([call, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('PROVIDER_TIMEOUT')), 15000); })]);
    const parsed = VerifiedEmployeeSchema.safeParse(value);
    if (!parsed.success) throw new ApiFailure(401, 'DINGTALK_REAUTHENTICATE');
    if (parsed.data.corpId !== config.corpId) throw new ApiFailure(403, 'FORBIDDEN');
    return parsed.data;
   } catch (error) { if (error instanceof ApiFailure) throw error; throw new ApiFailure(401, 'DINGTALK_REAUTHENTICATE'); }
   finally { if (timer !== undefined) clearTimeout(timer); }
  },
 };
}
