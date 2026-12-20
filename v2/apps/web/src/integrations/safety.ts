import {
    DingTalkExchangeInputSchema,
    ReservationDraftInputSchema,
    type DingTalkConfig,
    type NotificationState,
    type NotificationRecipient,
} from '@hms/contracts';
export function authorizationTarget(value: string | null, environment: DingTalkConfig['environment']): string | null {
    if (!value || environment !== 'CONFIGURED') return null;
    try {
        const url = new URL(value);
        if (
            url.protocol !== 'https:' ||
            url.hostname !== 'login.dingtalk.com' ||
            url.port ||
            url.username ||
            url.password ||
            url.hash ||
            url.pathname !== '/oauth2/auth'
        )
            return null;
        return url.href;
    } catch {
        return null;
    }
}
export function callbackInput(search: string, challengeId: string | null) {
    const query = new URLSearchParams(search);
    const authCodes = query.getAll('authCode'),
        codes = query.getAll('code');
    if (
        authCodes.length > 1 ||
        codes.length > 1 ||
        authCodes.length + codes.length === 0 ||
        (authCodes.length === 1 && codes.length === 1 && authCodes[0] !== codes[0]) ||
        query.getAll('state').length !== 1 ||
        query.has('error')
    )
        return null;
    const parsed = DingTalkExchangeInputSchema.safeParse({
        challengeId,
        state: query.get('state'),
        code: authCodes[0] ?? codes[0],
    });
    return parsed.success ? parsed.data : null;
}
export function notificationAction(
    state: NotificationState,
    recipients?: ReadonlyArray<Pick<NotificationRecipient, 'outcome'>>,
): 'RETRY' | 'READ' {
    if (state !== 'FAILED') return 'READ';
    return !recipients?.length || recipients.some((recipient) => recipient.outcome === 'FAILED') ? 'RETRY' : 'READ';
}
export const notificationRecipientLabels: Record<NotificationRecipient['outcome'], string> = {
    UNSENT: '待投递',
    ACCEPTED: '平台已受理，待确认送达',
    SUCCEEDED: '已确认送达',
    FAILED: '投递明确失败',
    INVALID: '身份不可用，未投递',
    FORBIDDEN: '接收资格已失效，未投递',
    UNKNOWN: '结果未知，需核对',
};
const notificationReasons = new Map<string, string>([
    ['RECIPIENT_NO_LONGER_ELIGIBLE', '员工已停用、岗位已变更或钉钉身份不再匹配，本次未向其投递。'],
    ['RECIPIENT_IDENTITY_UNAVAILABLE', '无法确认员工的钉钉身份，本次未向其投递。'],
    ['SUBMIT_INTERRUPTED', '提交过程中连接中断，请核对原投递结果，避免重复通知。'],
    ['NOTIFICATION_OUTCOME_UNKNOWN', '平台尚未确认投递结果，请查询原投递结果，避免重复通知。'],
    ['NOTIFICATION_RECIPIENT_FAILED', '有接收人未成功投递，请核对逐人结果；仅重试投递明确失败的接收人。'],
    ['NOTIFICATION_TOPIC_SKIPPED', '此事件不需要发送通知。'],
    ['NOTIFICATION_TEMPLATE_DISABLED', '通知产生时模板未启用，此事件无需投递。'],
    ['NOTIFICATION_NOT_CONFIGURED', '通知服务尚未配置，请联系管理员核对。'],
    ['NOTIFICATION_RECIPIENTS_REQUIRED', '尚未配置有效的前台接收人，请联系管理员核对岗位和通知设置。'],
    ['NOTIFICATION_TEMPLATE_INVALID', '通知模板无法生成有效内容，请联系管理员核对模板。'],
    ['NOTIFICATION_CONFIG_CHANGED', '通知服务配置已变更，请联系管理员核对原投递记录。'],
    ['NOTIFICATION_QUERY_FAILED', '暂时无法查询平台投递结果，系统稍后继续核对。'],
]);
export function notificationReason(code: string): string {
    return notificationReasons.get(code) ?? '平台返回需核对的结果，请查看当前投递状态。';
}
export function unregisteredPayload(during: { from: string; to: string }) {
    return ReservationDraftInputSchema.parse({
        source: 'FRONT_DESK',
        mode: 'ROOM_BLOCK',
        team: null,
        members: [],
        during,
        contact: null,
        referrer: null,
        remarks: '',
    });
}
export const approvalStates = {
    RECEIVED: '已接收',
    PROCESSING: '处理中',
    NEEDS_ACTION: '待处理',
    CREATED: '已建单',
    IGNORED: '已忽略',
    REVOKED: '来源已撤销',
};
export const notificationStates = {
    PENDING: '待发送或等待确认',
    SENT: '已确认送达',
    FAILED: '有接收人未成功投递',
    UNKNOWN: '结果未知，需核对',
    SKIPPED: '无需通知',
};
export const notificationTopics = {
    CHECK_IN: '入住',
    CLEANING: '清扫',
    MAINTENANCE: '维修',
    APPROVAL_ATTENTION: '审批待处理',
    NO_SHOW: '未到',
    OVERDUE: '逾期',
    RULE_FAILURE: '规则处理失败',
};
