import type { TaskSummary } from '@hms/contracts';

export function taskRoomLabel(room: Pick<TaskSummary['room'], 'buildingName' | 'number'>) {
  return `${room.buildingName} ${room.number}`;
}

export function canReassign(task: Pick<TaskSummary, 'allowedActions' | 'assignee'>) {
  return !!task.assignee && task.allowedActions.includes('ASSIGN');
}

export const taskTypeLabels={CLEANING:'清扫',MAINTENANCE:'维修',INSPECTION:'巡房'} as const;
export const taskStatusLabels={PENDING:'待处理',IN_PROGRESS:'进行中',DONE:'已完成',CANCELLED:'已取消'} as const;
export function displayTime(value:string|null):string{return value?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short',hour12:false}).format(new Date(value)):'未登记';}
