import { z } from 'zod';
import { containsSensitivePersonalText } from './privacy-text.js';
import { DateRangeSchema, IdSchema, RoomStateSchema, VersionSchema } from './inventory.js';
import { apiErrorSchema } from './errors.js';

const TASK_PRIVACY_MESSAGE = '任务资料请勿填写身份证号或联系电话，请使用专用客档功能。';
function safeTaskText(max: number) {
  return z.string().trim().max(max).refine(value => !containsSensitivePersonalText(value), TASK_PRIVACY_MESSAGE).meta({ description: TASK_PRIVACY_MESSAGE });
}
export const TaskTextSchema = safeTaskText(300);
export const TaskTypeSchema = z.enum(['CLEANING', 'MAINTENANCE', 'INSPECTION']);
export const TaskStatusSchema = z.enum(['PENDING', 'IN_PROGRESS', 'DONE', 'CANCELLED']);
export const TaskActionSchema = z.enum(['CLAIM', 'START', 'COMPLETE', 'ASSIGN', 'CANCEL']);
export const TaskStaffSchema = z.strictObject({ id: IdSchema, name: safeTaskText(100).min(1) });
export const TaskRoomSchema = z.strictObject({
  id: IdSchema, number: safeTaskText(40).min(1), buildingId: IdSchema, buildingName: safeTaskText(100).min(1), floorId: IdSchema, floorName: safeTaskText(100).min(1),
});
export const TaskBlockedReasonSchema = z.strictObject({ code: z.string().regex(/^[A-Z][A-Z_]{0,99}$/), message: TaskTextSchema.min(1) });
const TimestampSchema = z.iso.datetime({ offset: true });
export const TaskSummarySchema = z.strictObject({
  id: IdSchema, version: VersionSchema, type: TaskTypeSchema, status: TaskStatusSchema, description: TaskTextSchema,
  room: TaskRoomSchema, assignee: TaskStaffSchema.nullable(), createdAt: TimestampSchema,
  completedAt: TimestampSchema.nullable(), completedBy: TaskStaffSchema.nullable(),
  allowedActions: z.array(TaskActionSchema).max(5).refine(actions => new Set(actions).size === actions.length, '操作不能重复。'),
  blockedReasons: z.array(TaskBlockedReasonSchema).max(20),
}).refine(task => task.status === 'DONE'
  ? task.completedAt !== null && task.completedBy !== null && Date.parse(task.completedAt) >= Date.parse(task.createdAt)
  : task.completedAt === null && task.completedBy === null, '任务状态与完成记录不一致。');
export const TaskResponseSchema = z.strictObject({ task: TaskSummarySchema, roomState: RoomStateSchema });
export const TaskPageSchema = z.strictObject({ tasks: z.array(TaskSummarySchema).max(100), nextCursor: IdSchema.nullable(), generatedAt: TimestampSchema });
export const TaskOptionsSchema = z.strictObject({
  buildings: z.array(z.strictObject({ id: IdSchema, name: safeTaskText(100).min(1), floors: z.array(z.strictObject({ id: IdSchema, name: safeTaskText(100).min(1) })) })),
  assignees: z.array(TaskStaffSchema),
});
export const TaskQuerySchema = z.strictObject({ buildingId: IdSchema.optional(), floorId: IdSchema.optional(), type: TaskTypeSchema.optional(), status: TaskStatusSchema.optional(), after: IdSchema.optional() });
export const TaskVersionSchema = z.strictObject({ expectedVersion: VersionSchema });
export const TaskCompleteSchema = TaskVersionSchema.extend({ confirmed: z.literal(true) });
export const TaskAssignSchema = TaskVersionSchema.extend({ assigneeId: IdSchema.nullable() });
export const TaskCancelSchema = TaskVersionSchema.extend({ reason: TaskTextSchema.min(1) });
export const TaskCreateSchema = z.strictObject({
  roomId: IdSchema, expectedRoomVersion: VersionSchema, type: z.enum(['MAINTENANCE', 'INSPECTION']), description: TaskTextSchema.min(1),
  closure: z.strictObject({ during: DateRangeSchema, reason: TaskTextSchema.min(1) }).nullable(),
}).refine(task => task.type !== 'INSPECTION' || task.closure === null, { message: '巡房任务不能同时停用房间。', path: ['closure'] });
/** Mini task errors cannot carry reservation, guest or task-source details. */
export const TaskErrorSchema = apiErrorSchema.safeExtend({
  message: safeTaskText(1000).min(1), details: z.strictObject({ taskId: IdSchema.optional(), roomId: IdSchema.optional() }).optional(),
});
export const TaskOperationReceiptSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('NOT_FOUND') }),
  z.strictObject({ state: z.literal('COMPLETED'), status: z.number().int().min(200).max(599), body: z.union([TaskResponseSchema, TaskErrorSchema]) }),
]);
export type TaskType = z.infer<typeof TaskTypeSchema>;
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskAction = z.infer<typeof TaskActionSchema>;
export type TaskStaff = z.infer<typeof TaskStaffSchema>;
export type TaskSummary = z.infer<typeof TaskSummarySchema>;
export type TaskResponse = z.infer<typeof TaskResponseSchema>;
export type TaskPage = z.infer<typeof TaskPageSchema>;
export type TaskOptions = z.infer<typeof TaskOptionsSchema>;
export type TaskQuery = z.infer<typeof TaskQuerySchema>;
export type TaskVersion = z.infer<typeof TaskVersionSchema>;
export type TaskComplete = z.infer<typeof TaskCompleteSchema>;
export type TaskAssign = z.infer<typeof TaskAssignSchema>;
export type TaskCancel = z.infer<typeof TaskCancelSchema>;
export type TaskCreate = z.infer<typeof TaskCreateSchema>;
export type TaskOperationReceipt = z.infer<typeof TaskOperationReceiptSchema>;
