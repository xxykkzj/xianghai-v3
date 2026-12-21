import { createHash, createHmac } from 'node:crypto';
import { createDingTalkProviders, createWechatProvider } from '@hms/providers';
import type { RuntimeOptions } from './runtime.js';
import { personalDataConfig, personalDataServices } from './personal-data.js';
export const demoTemplate = 'O1-SYNTHETIC';
function dingTalkScope(corpId: string, clientId: string) {
 return 'dingtalk:' + createHash('sha256').update(JSON.stringify([corpId, clientId])).digest('hex');
}
export function configuredServices(environment: NodeJS.ProcessEnv = process.env): Pick<RuntimeOptions, 'personalData' | 'dingtalk' | 'approvals' | 'notifications' | 'wechat'> {
 const personalData = personalDataConfig(environment);
 personalDataServices(personalData);
 const config: ReturnType<typeof configuredServices> = { personalData };
 const mode = (name: string) => { const value = environment[name]; if (value !== undefined && value !== 'disabled' && value !== 'official') throw new Error('PROVIDER_MODE_INVALID'); return value === 'official'; };
 const enabledDingTalk = mode('V2_DINGTALK_MODE'), enabledWechat = mode('V2_WECHAT_MODE');
 const demo = environment['V2_O1_DEMO'] === 'true' && environment['V2_DATABASE_PURPOSE'] === 'uat';
 if (!enabledDingTalk && !enabledWechat && !demo) return config;
 if (!personalData) throw new Error('PROVIDER_PERSONAL_KEYS_REQUIRED');
 const required = (name: string) => { const value = environment[name]; if (!value || value.length > 256 || /[\s\u0000-\u001f]/u.test(value)) throw new Error('PROVIDER_CONFIG_INVALID'); return value; };
 const key = (purpose: string, scope: string) => createHmac('sha256', personalData.hmacKey).update(JSON.stringify(['hms.configured-provider.v1', purpose, scope])).digest();
 if (enabledDingTalk) {
  const corpId = required('V2_DINGTALK_CORP_ID'), clientId = required('V2_DINGTALK_CLIENT_ID'), clientSecret = required('V2_DINGTALK_CLIENT_SECRET'), agentId = required('V2_DINGTALK_AGENT_ID');
  const scopeId = dingTalkScope(corpId, clientId);
  const providers = createDingTalkProviders({ scopeId, corpId, clientId, clientSecret, agentId, approvalTimeZone: 'Asia/Shanghai' });
  config.dingtalk = { scopeId, corpId, clientId, environment: 'CONFIGURED', fingerprintKey: key('login', scopeId), provider: providers.identity };
  config.approvals = { scopeId, corpId, provider: providers.approvals, stream: providers.stream, activeKeyVersion: personalData.activeKeyVersion, encryptionKeys: personalData.draftEncryptionKeys, fingerprintKey: key('approvals', scopeId) };
  config.notifications = { scopeId, corpId, agentId, provider: providers.notifications };
 }
 if (demo) {
  // O1 的合成模板可离线登记，补拉和重试不能把演示实例号发到钉钉。
  const official = config.approvals;
  const scopeId = official?.scopeId ?? (environment['O1_DINGTALK_MODE'] === 'official'
   ? dingTalkScope(required('O1_DINGTALK_CORP_ID'), required('O1_DINGTALK_CLIENT_ID')) : 'o1:offline');
  config.approvals = {
   ...official, scopeId, activeKeyVersion: personalData.activeKeyVersion,
   encryptionKeys: personalData.draftEncryptionKeys, fingerprintKey: key('approvals', scopeId),
   provider: {
    async getInstance(input) {
     if (!official || input.templateId === demoTemplate) throw new Error('APPROVAL_DETAILS_UNAVAILABLE');
     return official.provider.getInstance(input);
    },
    async listInstances(input) {
     if (!official || input.templateId === demoTemplate) return { instanceIds: [], nextCursor: null };
     return official.provider.listInstances(input);
    },
   },
  };
 }
 if (enabledWechat) {
  const appId = required('V2_WECHAT_APP_ID'), appSecret = required('V2_WECHAT_APP_SECRET');
  config.wechat = { appId, hmacKey: key('wechat', appId), provider: createWechatProvider({ appId, appSecret }) };
 }
 return config;
}
