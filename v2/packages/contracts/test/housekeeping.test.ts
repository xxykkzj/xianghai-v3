import { describe, expect, it } from 'vitest';
import {
  TaskSummarySchema, TaskResponseSchema, TaskPageSchema, TaskOptionsSchema, TaskQuerySchema,
  TaskCreateSchema, TaskVersionSchema, TaskCompleteSchema, TaskAssignSchema, TaskCancelSchema,
  TaskOperationReceiptSchema, capabilitiesForRoles,
} from '../src/index.js';
const id = '10000000-0000-4000-8000-000000000001';
const staff = { id, name: '合成保洁员' };
const task = {
  id, version: 2, type: 'CLEANING', status: 'PENDING', description: '',
  room: { id, number: '合成101', buildingId: id, buildingName: '合成楼', floorId: id, floorName: '一层' },
  assignee: null, createdAt: '2026-10-03T01:00:00Z', completedAt: null, completedBy: null,
  allowedActions: ['CLAIM', 'START', 'COMPLETE'], blockedReasons: [],
};
const state = { baseState: 'NEEDS_CLEANING', needsVerification: false, verificationReasons: [], people: 0, occupiedBeds: 0, heldBeds: 0, unknownReason: null };

describe('HK-01 HK-03 HK-06 safe task contracts', () => {
  it('HK-06 accepts only the safe task projection at every nested boundary', () => {
    expect(TaskSummarySchema.parse(task)).toEqual(task);
    for (const key of ['reservationId', 'reservationReference', 'stayId', 'source', 'guest', 'phone', 'document', 'cards']) {
      expect(TaskSummarySchema.safeParse({ ...task, [key]: id }).success).toBe(false);
    }
    expect(TaskSummarySchema.safeParse({ ...task, room: { ...task.room, lockCode: 'private-lock' } }).success).toBe(false);
    expect(TaskSummarySchema.safeParse({ ...task, assignee: { ...staff, phone: 'synthetic' } }).success).toBe(false);
    expect(TaskSummarySchema.safeParse({ ...task, blockedReasons: [{ code: 'TASK_ROOM_OCCUPIED', message: '房间仍有人在住。', reservationId: id }] }).success).toBe(false);
  });
  it('HK-03 records terminal completion consistently and forbids duplicate action declarations', () => {
    expect(TaskSummarySchema.safeParse({ ...task, status: 'DONE', assignee: staff, completedAt: '2026-10-03T02:00:00Z', completedBy: staff, allowedActions: [] }).success).toBe(true);
    expect(TaskSummarySchema.safeParse({ ...task, status: 'DONE' }).success).toBe(false);
    expect(TaskSummarySchema.safeParse({ ...task, completedAt: '2026-10-03T02:00:00Z', completedBy: staff }).success).toBe(false);
    expect(TaskSummarySchema.safeParse({ ...task, allowedActions: ['CLAIM', 'CLAIM'] }).success).toBe(false);
  });
  it('HK-03 requires explicit confirmation and positive expected versions; actor/time cannot be assigned by clients', () => {
    expect(TaskVersionSchema.parse({ expectedVersion: 2 })).toEqual({ expectedVersion: 2 });
    expect(TaskCompleteSchema.parse({ expectedVersion: 2, confirmed: true })).toEqual({ expectedVersion: 2, confirmed: true });
    for (const input of [{ expectedVersion: 0, confirmed: true }, { expectedVersion: 2 }, { expectedVersion: 2, confirmed: false }, { expectedVersion: 2, confirmed: true, completedBy: id }, { expectedVersion: 2, confirmed: true, completedAt: '2026-10-03T02:00:00Z' }]) {
      expect(TaskCompleteSchema.safeParse(input).success).toBe(false);
    }
    expect(TaskAssignSchema.parse({ expectedVersion: 2, assigneeId: null }).assigneeId).toBeNull();
    expect(TaskAssignSchema.safeParse({ expectedVersion: 2, assigneeId: 'not-an-id' }).success).toBe(false);
    expect(TaskCancelSchema.safeParse({ expectedVersion: 2, reason: ' ' }).success).toBe(false);
  });
  it('HK-06 bounds task pages and options without revealing assignments or room-detail data', () => {
    expect(TaskPageSchema.parse({ tasks: [task], nextCursor: null, generatedAt: task.createdAt }).tasks).toHaveLength(1);
    expect(TaskPageSchema.safeParse({ tasks: Array.from({ length: 101 }, () => task), nextCursor: null, generatedAt: task.createdAt }).success).toBe(false);
    expect(TaskOptionsSchema.parse({ buildings: [{ id, name: '合成楼', floors: [{ id, name: '一层' }] }], assignees: [staff] }).assignees).toEqual([staff]);
    expect(TaskOptionsSchema.safeParse({ buildings: [], assignees: [{ ...staff, roles: ['ADMIN'] }] }).success).toBe(false);
    expect(TaskQuerySchema.parse({ status: 'DONE', after: id })).toEqual({ status: 'DONE', after: id });
    expect(TaskQuerySchema.safeParse({ reservationId: id }).success).toBe(false);
  });
  it('HK-03 HK-06 replays only task-safe bodies and does not treat NOT_FOUND as a success', () => {
    const body = { task, roomState: state };
    expect(TaskResponseSchema.parse(body)).toEqual(body);
    expect(TaskOperationReceiptSchema.parse({ state: 'COMPLETED', status: 200, body })).toEqual({ state: 'COMPLETED', status: 200, body });
    expect(TaskOperationReceiptSchema.parse({ state: 'NOT_FOUND' })).toEqual({ state: 'NOT_FOUND' });
    expect(TaskOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 409, body: { code: 'STALE_VERSION', message: '请刷新核对。', requestId: id, details: { taskId: id } } }).success).toBe(true);
    expect(TaskOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 409, body: { code: 'FORBIDDEN', message: '无权操作。', requestId: id, details: { reservationId: id } } }).success).toBe(false);
    expect(TaskOperationReceiptSchema.safeParse({ state: 'COMPLETED', status: 200, body: { ...body, source: id } }).success).toBe(false);
  });
});

describe('HK-05 HK-07 manual task creation boundaries', () => {
  const input = { roomId: id, expectedRoomVersion: 1, type: 'MAINTENANCE', description: '合成水龙头维修', closure: { during: { from: '2026-10-03', to: '2026-10-05' }, reason: '合成维修暂停使用' } };
  it('HK-01 HK-05 HK-07 allows only repair or inspection, with a finite optional repair closure', () => {
    expect(TaskCreateSchema.parse(input)).toEqual(input);
    expect(TaskCreateSchema.safeParse({ ...input, type: 'INSPECTION', closure: null }).success).toBe(true);
    expect(TaskCreateSchema.safeParse({ ...input, type: 'INSPECTION' }).success).toBe(false);
    expect(TaskCreateSchema.safeParse({ ...input, type: 'CLEANING', closure: null }).success).toBe(false);
    expect(TaskCreateSchema.safeParse({ ...input, closure: { ...input.closure, during: { from: '2026-10-03', to: '2026-10-03' } } }).success).toBe(false);
  });
  it('HK-06 rejects complete identity and phone values in human task text without returning them in messages', () => {
    for (const secret of ['110101199001010010', '13800138000', '１３８００１３８０００']) {
      for (const value of [{ ...input, description: `联系${secret}` }, { ...input, closure: { ...input.closure, reason: secret } }]) {
        const result = TaskCreateSchema.safeParse(value); expect(result.success).toBe(false);
        if (!result.success) expect(result.error.issues.map(issue => issue.message).join('')).not.toContain(secret);
      }
      expect(TaskCancelSchema.safeParse({ expectedVersion: 2, reason: secret }).success).toBe(false);
      expect(TaskSummarySchema.safeParse({ ...task, description: secret }).success).toBe(false);
    }
  });
  it('IAM-02 HK-05 housekeeping cannot manage or finish repair; front desk has task operations', () => {
    const housekeeping = capabilitiesForRoles(['HOUSEKEEPING']);
    expect(housekeeping).toEqual(expect.arrayContaining(['tasks.read', 'tasks.claim', 'tasks.start', 'tasks.cleaning.complete', 'tasks.inspection.complete']));
    expect(housekeeping).not.toContain('tasks.manage'); expect(housekeeping).not.toContain('tasks.maintenance.complete');
    expect(capabilitiesForRoles(['FRONT_DESK'])).toEqual(expect.arrayContaining(['tasks.manage', 'tasks.maintenance.complete']));
    expect(capabilitiesForRoles(['FRONT_DESK'])).not.toContain('wechat.bindings.manage');
    expect(capabilitiesForRoles(['ADMIN'])).toContain('wechat.bindings.manage');
  });
});
