import { operationalStatusSchema } from './operations.js';
export * from './operations.js';
import { z } from 'zod';

export * from './ledger.js';
export * from './ledger-import.js';
export * from './capabilities.js';
export * from './session.js';
import { sessionSchema, staffListSchema, staffAccessSchema } from './session.js';
export * from './errors.js';
import { apiErrorSchema } from './errors.js';

export const notificationMessageSchema = z.strictObject({
  eventId: z.string().min(1).max(128), text: z.string().min(1).max(2000),
});
export type NotificationMessage = z.infer<typeof notificationMessageSchema>;

export const SessionResponseSchema = sessionSchema;
export const StaffListResponseSchema = staffListSchema;
export const StaffAccessResponseSchema = staffAccessSchema;
export const ApiErrorSchema = apiErrorSchema;

export const healthResponseSchema = z.strictObject({ status: z.literal('ok') });
export const logoutResponseSchema = z.strictObject({ ok: z.literal(true) });
export const auditEventSchema = z.strictObject({
  id: z.string(), actor_id: z.string().nullable(), action: z.string(), entity_type: z.string(),
  entity_id: z.string(), before_after: z.unknown(), request_id: z.string(),
  occurred_at: z.iso.datetime({ offset: true }), recorded_at: z.iso.datetime({ offset: true }),
});
export const auditPageSchema = z.strictObject({ events: z.array(auditEventSchema).max(100), nextCursor: z.string().nullable() });
export const operationsHealthSchema = z.strictObject({
  operations: operationalStatusSchema,
  outbox: z.array(z.strictObject({ state: z.enum(['PENDING', 'SENT', 'FAILED', 'UNKNOWN', 'SKIPPED']), count: z.number().int().nonnegative() })),
  stayRules: z.strictObject({ unresolvedFailures: z.number().int().nonnegative(), latestFailureAt: z.iso.datetime({ offset: true }).nullable() }),
});

export * from './inventory.js';

export * from './reservations.js';

export * from './stay-facts.js';
export * from './stays.js';

export * from './teams.js';
export * from './receipts.js';

export * from './housekeeping.js';
export * from './mini.js';

export * from './approvals.js';
export * from './notifications.js';
export * from './dingtalk-auth.js';

export * from './reports.js';

export * from './devices.js';

export * from './card-risk.js';

export * from './device-command-requests.js';

export * from './room-checkout.js';

export * from './device-move.js';

export * from './departure-device.js';

export * from './people.js';
export * from './stay-history.js';

export { containsSensitivePersonalText, replaceSensitivePersonalText } from './privacy-text.js';

export * from './blacklists.js';
export * from './uat-password.js';

export * from './accounts.js';
