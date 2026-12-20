import { describe, expect, it } from 'vitest';
import { NotificationSchema } from '@hms/contracts';
import { renderNotificationTemplate } from '@hms/domain';
import { DEFAULT_NOTIFICATION_TEMPLATES, renderWorkNotification } from './notification-render.js';
const id = '20fdf2fd-1067-48fc-bf72-b19663169562';
const reference = `XH-${id}`;
const values = { reservationReference: reference, roomNumber: '合成101', ruleName: '逾期处理', status: '待核对', internalLink: `/reservations/${id}`, maskedPhone: '[未登记]' };
describe('NTF-01 NTF-03 M7-R1 structured identifiers never become phone data', () => {
  it.each(Object.entries(DEFAULT_NOTIFICATION_TEMPLATES))('%s preserves the exact reservation UUID and internal link', (_topic, template) => {
    const rendered = renderWorkNotification(template, values);
    expect(rendered).toContain(values.internalLink);
    if (template.includes('{{reservationReference}}')) expect(rendered).toContain(reference);
  });
  it('allows bare UUID fixture references and every real link family', () => {
    expect(renderNotificationTemplate('{{reservationReference}}', { reservationReference: id })).toBe(id);
    for (const route of ['reservations', 'approvals', 'tasks', 'notifications']) {
      const link = `/${route}/${id}`;
      expect(renderNotificationTemplate('{{internalLink}}', { internalLink: link })).toBe(link);
    }
  });
  it('the notification list DTO can represent the same successfully delivered reference', () => {
    const dto = { id, version: 1, topic: 'OVERDUE', state: 'SENT', phase: 'COMPLETE', businessReference: reference, recipients: [], recipientCount: 0, acceptedCount: 0, succeededCount: 0, failedCount: 0, unknownCount: 0, skippedCount: 0, attemptCount: 1, nextAttemptAt: null, lastSafeErrorCode: null, createdAt: '2026-10-03T15:00:00Z', updatedAt: '2026-10-03T15:00:00Z' };
    expect(NotificationSchema.parse(dto).businessReference).toBe(reference);
    expect(NotificationSchema.safeParse({ ...dto, businessReference: '联系电话19900000000' }).success).toBe(false);
  });
  it('still rejects phone/document literals and private or malformed interpolations', () => {
    for (const text of ['联系电话19900000000', '证件110101199001010011', '联系电话１９９００００００００']) expect(() => renderNotificationTemplate(text, {})).toThrow();
    for (const key of ['reservationReference', 'roomNumber', 'ruleName', 'status'] as const) {
      for (const value of ['19900000000', '联系人１９９００００００００', '证件110101199001010011', 'https://outside.invalid/private', 'line\nbreak']) expect(() => renderNotificationTemplate(`{{${key}}}`, { [key]: value })).toThrow();
    }
    for (const bad of [`/reservations/${id}?phone=19900000000`, `/reservations/${id}/extra`, `/staff/${id}`, '//outside.invalid/path', '/tasks/19900000000', `/tasks/xxxxxxxx-xxxx-xxxx-xxxx-b19663169562`]) expect(() => renderNotificationTemplate('{{internalLink}}', { internalLink: bad })).toThrow();
    expect(() => renderNotificationTemplate('{{reservationReference}}', { reservationReference: 'XH-xxxxxxxx-xxxx-xxxx-xxxx-b19663169562' })).toThrow();
    expect(() => renderNotificationTemplate('{{maskedPhone}}', { maskedPhone: '19900000000' })).toThrow();
    expect(renderNotificationTemplate('{{maskedPhone}}', { maskedPhone: '199****0000' })).toBe('199****0000');
  });
});
