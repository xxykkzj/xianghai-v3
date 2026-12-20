import { expect, it, vi } from 'vitest';
import { configuredServices } from './configured-services.js';
import { deploymentListenHost } from './deployment-config.js';
const keys = { V2_PERSONAL_KEY_VERSION: 'synthetic-v1', V2_IDENTITY_ENCRYPTION_KEY: '11'.repeat(32), V2_IDENTITY_HMAC_KEY: '22'.repeat(32), V2_DRAFT_ENCRYPTION_KEY: '33'.repeat(32) };
const ding = { V2_DINGTALK_MODE: 'official', V2_DINGTALK_CORP_ID: 'synthetic-corp', V2_DINGTALK_CLIENT_ID: 'synthetic-client', V2_DINGTALK_CLIENT_SECRET: 'synthetic-secret', V2_DINGTALK_AGENT_ID: '123456' };
it('OPS-02 credentials alone never opt in to real providers; both entrypoints can preserve personal-data configuration', () => {
 const config = configuredServices({ ...keys, ...ding, V2_DINGTALK_MODE: undefined });
 expect(config.personalData?.activeKeyVersion).toBe('synthetic-v1'); expect(config.dingtalk).toBeUndefined(); expect(config.approvals).toBeUndefined(); expect(config.wechat).toBeUndefined();
});
it('IAM-01 IAM-03 APR-01 NTF-01 HK-02 explicit provider mode validates without network; scoped purpose keys remain separate', () => {
 const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
 try {
  const config = configuredServices({ ...keys, ...ding, V2_WECHAT_MODE: 'official', V2_WECHAT_APP_ID: 'wxsynthetic', V2_WECHAT_APP_SECRET: 'synthetic-wechat-secret' });
  expect(config.dingtalk?.environment).toBe('CONFIGURED'); expect(config.approvals?.corpId).toBe(ding.V2_DINGTALK_CORP_ID); expect(config.approvals?.stream).toBeDefined(); expect(config.notifications?.agentId).toBe('123456'); expect(config.wechat?.appId).toBe('wxsynthetic');
  expect(config.dingtalk?.fingerprintKey).not.toEqual(config.approvals?.fingerprintKey); expect(config.wechat?.hmacKey).not.toEqual(config.dingtalk?.fingerprintKey); expect(config.dingtalk?.fingerprintKey).not.toEqual(Buffer.from(keys.V2_IDENTITY_HMAC_KEY, 'hex'));
  const again = configuredServices({ ...keys, ...ding }); expect(again.dingtalk?.scopeId).toBe(config.dingtalk?.scopeId); expect(again.dingtalk?.fingerprintKey).toEqual(config.dingtalk?.fingerprintKey);
  const changed = configuredServices({ ...keys, ...ding, V2_DINGTALK_CORP_ID: 'other-synthetic-corp' }); expect(changed.dingtalk?.scopeId).not.toBe(config.dingtalk?.scopeId); expect(changed.dingtalk?.fingerprintKey).not.toEqual(config.dingtalk?.fingerprintKey); expect(fetch).not.toHaveBeenCalled();
 } finally { fetch.mockRestore(); }
});
it('OPS-02 incomplete, ambiguous and invalid deployment provider configuration fails closed', () => {
 for (const env of [ding, { ...keys, ...ding, V2_DINGTALK_CLIENT_SECRET: undefined }, { ...keys, V2_DINGTALK_MODE: 'yes' }, { ...keys, V2_WECHAT_MODE: 'official' }, { ...keys, V2_WECHAT_MODE: 'wrong' }, { ...keys, ...ding, V2_DRAFT_ENCRYPTION_KEY: keys.V2_IDENTITY_ENCRYPTION_KEY }]) expect(() => configuredServices(env)).toThrow();
});
it('OPS-02 containers can explicitly listen internally; invalid or accidental public host values are rejected', () => {
 expect(deploymentListenHost({})).toBe('127.0.0.1'); expect(deploymentListenHost({ V2_LISTEN_HOST: '0.0.0.0' })).toBe('0.0.0.0'); expect(() => deploymentListenHost({ V2_LISTEN_HOST: 'example.com' })).toThrow();
});
