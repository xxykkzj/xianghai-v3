import { expect, it } from 'vitest';
import { capabilitiesForRoles } from '@hms/contracts';
import { taskAvailability } from './housekeeping-read.js';

const task = { type: 'CLEANING', status: 'IN_PROGRESS', assignee_id: 'other', closure_id: null } as const;

it.each(['ADMIN', 'FRONT_DESK'] as const)('%s 可改派他人的进行中任务，不能代为完成', role => {
  const actor = { id: 'me', capabilities: capabilitiesForRoles([role]), audience: 'WEB' } as const;
  expect(taskAvailability(task, actor, false)).toEqual({ allowedActions: ['ASSIGN'], blockedReasons: [] });
  expect(taskAvailability(task, actor, true).blockedReasons.map(reason => reason.code)).toEqual(['TASK_ROOM_OCCUPIED']);
  expect(taskAvailability({ ...task, status: 'DONE' }, actor, false).allowedActions).toEqual([]);
});

it('保洁仍需联系前台，不能改派或完成他人的任务', () => {
  const actor = { id: 'me', capabilities: capabilitiesForRoles(['HOUSEKEEPING']), audience: 'WEB' } as const;
  expect(taskAvailability(task, actor, false)).toMatchObject({
    allowedActions: [], blockedReasons: [{ code: 'TASK_ASSIGNED_TO_OTHER' }],
  });
});
