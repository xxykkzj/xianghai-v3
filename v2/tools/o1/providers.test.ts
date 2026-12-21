import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { configuredServices, demoTemplate } from '../../apps/api/src/configured-services.js';

const key = () => randomBytes(32).toString('hex');
const demo = {
  V2_DATABASE_PURPOSE: 'uat', V2_O1_DEMO: 'true', V2_PERSONAL_KEY_VERSION: 'test',
  V2_IDENTITY_ENCRYPTION_KEY: key(), V2_IDENTITY_HMAC_KEY: key(), V2_DRAFT_ENCRYPTION_KEY: key(),
  V2_DINGTALK_MODE: 'disabled', V2_WECHAT_MODE: 'disabled',
};

it('keeps the offline approval inbox exclusive to O1 UAT and leaves external services disabled', async () => {
  expect(configuredServices({ ...demo, V2_DATABASE_PURPOSE: 'production' }).approvals).toBeUndefined();
  expect(configuredServices({ ...demo, V2_O1_DEMO: 'false' }).approvals).toBeUndefined();
  const services = configuredServices(demo);
  expect(services.dingtalk).toBeUndefined();
  expect(services.wechat).toBeUndefined();
  expect(services.notifications).toBeUndefined();
  expect(services.approvals?.stream).toBeUndefined();
  const { provider, scopeId } = services.approvals!;
  const query = { scopeId, templateId: demoTemplate };
  await expect(provider.getInstance({ ...query, instanceId: 'synthetic' })).rejects.toThrow('APPROVAL_DETAILS_UNAVAILABLE');
  await expect(provider.listInstances({ ...query, from: '', to: '', cursor: null }))
    .resolves.toEqual({ instanceIds: [], nextCursor: null });
});

it('selects a separate inbox per app without supplying credentials or starting a stream in bootstrap', () => {
  const bootstrap = { ...demo, O1_DINGTALK_MODE: 'official', O1_DINGTALK_CORP_ID: key(), O1_DINGTALK_CLIENT_ID: key() };
  const first = configuredServices(bootstrap);
  expect(first.approvals?.scopeId).toMatch(/^dingtalk:/);
  expect(first.approvals?.scopeId).not.toBe(configuredServices({ ...bootstrap, O1_DINGTALK_CLIENT_ID: key() }).approvals?.scopeId);
  expect(first.approvals?.stream).toBeUndefined();
  expect(first.dingtalk).toBeUndefined();
});
