import { createHash } from 'node:crypto';
import { validateUatPasswords, type UatPasswordConfiguration } from './uat-password-config.js';
import { notificationServices, type NotificationConfiguration } from './notification-service.js';
import { dingtalkServices, type DingTalkConfiguration } from './dingtalk-service.js';
import { approvalServices, type ApprovalConfiguration } from './approval-service.js';
import { AnonymousAuditGate } from './anonymous-audit.js';
import { wechatServices, type WechatConfiguration } from './wechat-service.js';
import { personalDataServices, type PersonalDataConfig } from './personal-data.js';
import { createDatabase, verifyMigrations, validateEnvironment } from '@hms/db';
import { redactSensitive } from '@hms/domain';
import { inspectDatabaseUrl, type DatabasePurpose } from '@hms/db/safety';
import { PgBoss } from 'pg-boss';
export const RUNTIME = Symbol('hms-runtime');
export interface RuntimeOptions {
  accountsEnabled?: boolean;
  uatPasswords?: UatPasswordConfiguration | undefined;
  notifications?: NotificationConfiguration | undefined;
  dingtalk?: DingTalkConfiguration | undefined;
  approvals?: ApprovalConfiguration | undefined;
  approvalQueue?: string;
  wechat?: WechatConfiguration | undefined;
  personalData?: PersonalDataConfig | undefined;
  connectionString: string; origin: string; secureCookies: boolean;
  markerToken?: string; migrationsDir?: string; databasePurpose?: DatabasePurpose;
  /** Explicit test isolation; UAT keeps the shared production queue name. */
  outboxQueue?: string;
  scheduledJobs?: boolean;
  logSink?: (entry: Record<string, unknown>) => void;
}
export const legacyApprovalQueue = 'hms.approvals';
export const approvalQueueOptions = { retryLimit: 5, retryDelay: 1, retryBackoff: true, expireInSeconds: 60 };
export function scopedApprovalQueue(scopeId: string) {
  return legacyApprovalQueue + '.' + createHash('sha256').update(scopeId).digest('hex').slice(0, 32);
}
export async function createRuntime(options: RuntimeOptions) {
  const notifications = notificationServices(options.notifications);
  const dingtalk = dingtalkServices(options.dingtalk, options.origin);
  const approvals = approvalServices(options.approvals);
  const personalData = personalDataServices(options.personalData);
  const wechat = wechatServices(options.wechat);
  const origin = new URL(options.origin);
  if (origin.origin !== options.origin || (options.secureCookies && origin.protocol !== 'https:')) throw new Error('ORIGIN_CONFIG_INVALID');
  const purpose = options.databasePurpose ?? (decodeURIComponent(new URL(options.connectionString).pathname).includes('_test') ? 'test' : 'uat');
  const uatPasswords = validateUatPasswords(options.uatPasswords, purpose);
  inspectDatabaseUrl(options.connectionString, purpose);
  if (options.outboxQueue !== undefined && purpose !== 'test') throw new Error('OUTBOX_QUEUE_TEST_ONLY');
  if (options.approvalQueue !== undefined && purpose !== 'test') throw new Error('APPROVAL_QUEUE_TEST_ONLY');
  const approvalQueue = options.approvalQueue ?? scopedApprovalQueue(approvals?.scopeId ?? 'disabled');
  const outboxQueue = options.outboxQueue ?? 'hms.outbox';
  const database = createDatabase(options.connectionString);
  try {
    await verifyMigrations(database.pool, options.migrationsDir);
    await validateEnvironment(database.pool, options.connectionString, purpose, options.markerToken);
  } catch (error) { await database.destroy(); throw error; }
  const log = (entry: Record<string, unknown>) => options.logSink?.(redactSensitive(entry) as Record<string, unknown>);
  const boss = new PgBoss({ connectionString: options.connectionString, schema: 'm0_jobs', migrate: false, schedule: options.scheduledJobs ?? false, supervise: true });
  boss.on('error', () => log({ level: 'error', code: 'QUEUE_ERROR' }));
  try {
    await boss.start();
    await boss.createQueue(approvalQueue, approvalQueueOptions);
    await boss.createQueue(outboxQueue, { retryLimit: 5, retryDelay: 1, retryBackoff: true, expireInSeconds: 30 });
  } catch (error) { await boss.stop(); await database.destroy(); throw error; }
  return { ...database, accountsEnabled: options.accountsEnabled === true, uatPasswords, boss, outboxQueue, notifications, dingtalk, approvals, approvalQueue, anonymousAudit: new AnonymousAuditGate(), personalData, wechat, origin: options.origin, secureCookies: options.secureCookies, log,
    close: async () => { try { await boss.stop({ graceful: true, timeout: 5_000 }); } finally { await database.destroy(); } } };
}
export type Runtime = Awaited<ReturnType<typeof createRuntime>>;
