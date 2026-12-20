import { notificationMessageSchema, type NotificationMessage } from '@hms/contracts';
import { redactSensitiveText } from '@hms/domain';

export interface NotificationSimulatorOptions { readonly failFirst?: number }
export type SimulatedNotificationResult =
  | { readonly ok: true; readonly deliveryId: string }
  | { readonly ok: false; readonly code: 'SIMULATED_FAILURE' };

/** In-memory synthetic adapter: no credentials, network access or production transport. */
export function createNotificationSimulator(options: NotificationSimulatorOptions = {}) {
  let failuresLeft = options.failFirst ?? 0;
  if (!Number.isSafeInteger(failuresLeft) || failuresLeft < 0 || failuresLeft > 1000) {
    throw new Error('模拟通知失败次数必须是 0 至 1000 的整数。');
  }
  const delivered = new Map<string, NotificationMessage>();
  return {
    send(input: NotificationMessage): Promise<SimulatedNotificationResult> {
      const message = notificationMessageSchema.parse(input);
      const safeMessage = { ...message, text: redactSensitiveText(message.text) };
      const previous = delivered.get(message.eventId);
      if (previous && previous.text !== safeMessage.text) throw new Error('同一通知事件的内容不能改变。');
      if (previous) return Promise.resolve({ ok: true, deliveryId: `simulated:${message.eventId}` });
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        return Promise.resolve({ ok: false, code: 'SIMULATED_FAILURE' });
      }
      delivered.set(message.eventId, safeMessage);
      return Promise.resolve({ ok: true, deliveryId: `simulated:${message.eventId}` });
    },
    deliveries(): NotificationMessage[] { return [...delivered.values()].map((message) => ({ ...message })); },
  };
}
export { createWechatSimulator } from './wechat.js';

export { createDingTalkIdentitySimulator } from './dingtalk-identity.js';

export { createWorkNotificationSimulator } from './work-notification.js';

export { createApprovalSimulator } from './approvals.js';
export { createApprovalStreamSimulator } from './approval-stream.js';
