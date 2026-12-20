import { describe, expect, it } from 'vitest';
import { authorizationTarget, callbackInput, notificationAction, notificationReason, unregisteredPayload } from './safety';

describe('M6 IAM-01 IAM-02 NTF-02 Q12 页面安全边界', () => {
    it('只允许 HTTPS 钉钉官方 OAuth 地址，拒绝相似域名、凭据、非授权路径与合成环境外跳', () => {
        const valid = 'https://login.dingtalk.com/oauth2/auth?client_id=synthetic';
        expect(authorizationTarget(valid, 'CONFIGURED')).toBe(valid);
        for (const url of [
            'http://login.dingtalk.com/oauth2/auth',
            'https://login.dingtalk.com.evil.invalid/oauth2/auth',
            'https://person:password@login.dingtalk.com/oauth2/auth',
            'https://login.dingtalk.com/other',
            '//login.dingtalk.com/oauth2/auth',
        ])
            expect(authorizationTarget(url, 'CONFIGURED')).toBeNull();
        expect(authorizationTarget(valid, 'SYNTHETIC')).toBeNull();
    });
    it('单别名回调必须唯一 code/state 与有效 challenge UUID，不接受重复 query 或不完整回调', () => {
        const id = '00000000-0000-4000-8000-000000000099',
            state = 's'.repeat(32);
        expect(callbackInput(`?code=synthetic-code&state=${state}`, id)).toEqual({
            challengeId: id,
            state,
            code: 'synthetic-code',
        });
        expect(callbackInput(`?authCode=synthetic-code&state=${state}`, id)).toEqual({
            challengeId: id,
            state,
            code: 'synthetic-code',
        });
        expect(callbackInput(`?authCode=a&code=b&state=${state}`, id)).toBeNull();
        expect(callbackInput(`?code=a&code=b&state=${state}`, id)).toBeNull();
        expect(callbackInput(`?code=a&state=${state}`, 'broken')).toBeNull();
        expect(callbackInput('?error=denied', id)).toBeNull();
    });
    it.each([
        '?authCode=synthetic-code&code=synthetic-code',
        '?code=synthetic-code&authCode=synthetic-code',
        '?authCode=synthetic%2Dcode&code=synthetic-code',
    ])('相同的两个授权码别名规范为一个 code：%s', (search) => {
        const id = '00000000-0000-4000-8000-000000000099',
            state = 's'.repeat(32);
        expect(callbackInput(`${search}&state=${state}`, id)).toEqual({
            challengeId: id,
            state,
            code: 'synthetic-code',
        });
    });
    it.each([
        '?authCode=a&code=b',
        '?code=b&authCode=a',
        '?authCode=a&authCode=a',
        '?code=a&code=a',
        '?authCode=a&authCode=a&code=a',
        '?authCode=a&code=a&code=a',
        '?authCode=&code=a',
        '?authCode=a&code=',
        '?authCode=&code=',
        '?authCode=a&code=a&error=denied',
        '?authCode=a&code=a&error=',
    ])('拒绝重复同名、不同或空别名及平台错误：%s', (search) => {
        expect(callbackInput(`${search}&state=${'s'.repeat(32)}`, '00000000-0000-4000-8000-000000000099')).toBeNull();
    });
    it('双别名仍要求唯一合法 state、有效 challenge 及原授权码长度限制', () => {
        const id = '00000000-0000-4000-8000-000000000099',
            state = 's'.repeat(32),
            aliases = '?authCode=a&code=a';
        for (const query of ['', `&state=${state}&state=${state}`, `&state=${'s'.repeat(31)}`, `&state=${'s'.repeat(257)}`])
            expect(callbackInput(`${aliases}${query}`, id)).toBeNull();
        for (const challenge of [null, '', 'broken'])
            expect(callbackInput(`${aliases}&state=${state}`, challenge)).toBeNull();
        const maximumCode = 'a'.repeat(4096);
        expect(callbackInput(`?authCode=${maximumCode}&code=${maximumCode}&state=${state}`, id)?.code).toBe(maximumCode);
        const excessiveCode = `${maximumCode}a`;
        expect(callbackInput(`?authCode=${excessiveCode}&code=${excessiveCode}&state=${state}`, id)).toBeNull();
    });
    it('未知、已送达、无需通知均不开放普通重发；仅失败允许重试', () => {
        expect(notificationAction('FAILED')).toBe('RETRY');
        for (const state of ['UNKNOWN', 'SENT', 'PENDING', 'SKIPPED'] as const)
            expect(notificationAction(state)).toBe('READ');
    });
    it('NTF-02 逐人均失效或已成功时不再提供重试，仅明确失败及旧无明细回执保留入口', () => {
        expect(notificationAction('FAILED', [{ outcome: 'SUCCEEDED' }, { outcome: 'FORBIDDEN' }])).toBe('READ');
        expect(notificationAction('FAILED', [{ outcome: 'INVALID' }])).toBe('READ');
        expect(notificationAction('FAILED', [{ outcome: 'FAILED' }, { outcome: 'SUCCEEDED' }])).toBe('RETRY');
        expect(notificationAction('FAILED', [])).toBe('RETRY');
        expect(notificationAction('FAILED')).toBe('RETRY');
        expect(notificationAction('UNKNOWN', [{ outcome: 'FAILED' }])).toBe('READ');
    });
    it('通知原因给出明确中文，未知平台代码只显示固定核对提示', () => {
        expect(notificationReason('NOTIFICATION_OUTCOME_UNKNOWN')).toBe('平台尚未确认投递结果，请查询原投递结果，避免重复通知。');
        expect(notificationReason('NOTIFICATION_RECIPIENT_FAILED')).toBe('有接收人未成功投递，请核对逐人结果；仅重试投递明确失败的接收人。');
        for (const code of ['PROVIDER_UNRECOGNIZED_42', 'NOTIFICATION_FUTURE_REASON', 'constructor']) {
            expect(notificationReason(code)).toBe('平台返回需核对的结果，请查看当前投递状态。');
            expect(notificationReason(code)).not.toContain(code);
        }
    });
    it('无登记预约永远不造访客、团队和个人联系方式，仍严格核对日期', () => {
        const body = unregisteredPayload({ from: '2027-12-01', to: '2027-12-03' });
        expect(body).toMatchObject({
            source: 'FRONT_DESK',
            mode: 'ROOM_BLOCK',
            team: null,
            members: [],
            contact: null,
            referrer: null,
            remarks: '',
        });
        expect(() => unregisteredPayload({ from: '2027-12-03', to: '2027-12-03' })).toThrow();
    });
});
