import { getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { auditPageSchema, IdSchema, NotificationTopicSchema, StaffListResponseSchema } from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../api';
import { useSession } from '../stores/session';
export const auditEntities = {
"retention_run":"资料清理记录","backup":"备份及恢复","legacy_import":"旧库迁移",
 staff: '员工', session: '登录会话', outbox: '通知投递', building: '楼栋', floor: '楼层', room_type: '房型', room: '房间',
 room_closure: '房间关闭', inventory_import_batch: '房源导入', reservation: '预订', reservation_draft: '预订草稿',
 approval_inbox: '审批收件', approval_mapping: '审批映射', approval_correction_draft: '审批修正草稿',
 approval_backfill: '审批补拉', approval_operation: '审批操作', report_export: '统计导出', person: '客档', personal_export: '资料导出',
 blacklist_entry: '黑名单条目', blacklist_import: '黑名单导入', task: '清扫或维修任务', room_stay: '住宿段',
 device_pairing: '设备配对', room_checkout_intent: '整房退卡', team_roster_import_batch: '团队名单导入', team_category: '团队类别',
 stay_settings: '住宿规则设置', device: '设备', device_desk: '桌位', device_command: '设备命令', device_move_preparation: '设备换房准备',
 notification_settings: '通知设置', notification_template: '通知模板',
} as const;
export type AuditTarget = { entityType: string; id: string };
export function auditTarget(entityType: string, id: string): AuditTarget | null {
 if (!Object.hasOwn(auditEntities, entityType)) return null;
 const valid = entityType === 'notification_settings' ? id === 'singleton'
  : entityType === 'notification_template' ? NotificationTopicSchema.safeParse(id).success : IdSchema.safeParse(id).success;
 return valid ? { entityType, id } : null;
}
type AuditPage = ReturnType<typeof auditPageSchema.parse>;
export function useAuditTrail() {
 const session = useSession(), epoch = session.epoch;
 const target = shallowRef<AuditTarget | null>(null), events = shallowRef<AuditPage['events']>([]), nextCursor = ref<string | null>(null);
 const loaded = ref(false), loading = ref(false), staffLoading = ref(false);
 const failure = shallowRef<RequestFailure | null>(null), staffFailure = shallowRef<RequestFailure | null>(null);
 const names = shallowRef(new Map<string, string>());
 let sequence = 0, alive = true, controller: AbortController | null = null;
 const cursors = new Set<string>();
 const permitted = () => alive && session.epoch === epoch && session.has('audit.read');
 const active = (current: number) => permitted() && current === sequence;
 function clear() {
  ++sequence; controller?.abort(); controller = null;
  target.value = null; events.value = []; nextCursor.value = null; names.value = new Map(); cursors.clear();
  loaded.value = false; loading.value = false; staffLoading.value = false; failure.value = null; staffFailure.value = null;
 }
 async function readPage(current: number, after: string | null) {
  if (!active(current) || !target.value || !controller) return;
  loading.value = true; failure.value = null;
  const { entityType, id } = target.value;
  try {
   const page = await request(`/api/audit/${entityType}/${encodeURIComponent(id)}${after ? '?after='+encodeURIComponent(after) : ''}`, auditPageSchema, { signal: controller.signal });
   if (!active(current)) return;
   if (page.nextCursor !== null && (!IdSchema.safeParse(page.nextCursor).success || cursors.has(page.nextCursor) || page.events.at(-1)?.id !== page.nextCursor)) {
    throw new RequestFailure('unknown', 'RESPONSE_UNRECOGNIZED', '分页结果未能核对，请重新查询当前对象。');
   }
   const unique = new Map(events.value.map(event => [event.id, event]));
   for (const event of page.events) if (!unique.has(event.id)) unique.set(event.id, event);
   events.value = [...unique.values()]; nextCursor.value = page.nextCursor; loaded.value = true;
   if (page.nextCursor) cursors.add(page.nextCursor);
  } catch (error: unknown) {
   if (!active(current)) return;
   failure.value = toFailure(error);
   if ([401, 403].includes(failure.value.httpStatus ?? 0)) { events.value = []; nextCursor.value = null; names.value = new Map(); await session.refresh(); }
  } finally { if (active(current)) loading.value = false; }
 }
 async function readStaff(current: number) {
  if (!active(current) || !session.has('staff.read') || !controller) return;
  staffLoading.value = true;
  try {
   const result = await request('/api/staff', StaffListResponseSchema, { signal: controller.signal });
   if (active(current) && session.has('staff.read')) names.value = new Map(result.staff.map(staff => [staff.id, staff.name]));
  } catch (error: unknown) {
   if (!active(current)) return;
   staffFailure.value = toFailure(error);
   if ([401, 403].includes(staffFailure.value.httpStatus ?? 0)) await session.refresh();
  } finally { if (active(current)) staffLoading.value = false; }
 }
 async function load(input: AuditTarget) {
  clear();
  if (!permitted()) return;
  const parsed = auditTarget(input.entityType, input.id);
  if (!parsed) { failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请选择查询对象并填写有效的记录编号。'); return; }
  target.value = parsed; controller = new AbortController(); const current = sequence;
  await Promise.all([readPage(current, null), readStaff(current)]);
 }
 async function more() { if (permitted() && !loading.value && nextCursor.value) await readPage(sequence, nextCursor.value); }
 function actorName(id: string | null): string {
  if (id === null) return '系统处理';
  return permitted() && session.has('staff.read') ? names.value.get(id) ?? '员工资料不可用' : '员工资料不可用';
 }
 watch(() => [session.epoch, session.has('audit.read'), session.has('staff.read')] as const, () => {
  if (!permitted()) clear(); else if (!session.has('staff.read')) names.value = new Map();
 }, { flush: 'sync' });
 if (getCurrentScope()) onScopeDispose(() => { alive = false; clear(); });
 return { target, events, nextCursor, loaded, loading, staffLoading, failure, staffFailure, actorName, load, more };
}
