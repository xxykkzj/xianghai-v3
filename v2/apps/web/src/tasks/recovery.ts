import { RequestFailure } from '../api';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Discover only the current employee's task scopes; the original hook validates each operation UUID. */
export function pendingTaskIds(staffId: string): { ids: string[]; failure: RequestFailure | null } {
  const ids: string[] = [];
  const prefix = `hms:reservation-operation:${staffId}:task:`;
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (!uuid.test(id)) throw new Error('Invalid task scope');
      if (sessionStorage.getItem(key) !== null) ids.push(id);
    }
    return { ids: [...new Set(ids)], failure: null };
  } catch {
    return { ids, failure: new RequestFailure('rejected', 'RECOVERY_UNAVAILABLE', '无法读取本机任务核对编号。请保留本机资料并联系管理员核对，暂不提交新的任务操作。') };
  }
}
