import { ref, shallowRef } from 'vue';
import { TaskCancelSchema, TaskOperationReceiptSchema, TaskResponseSchema, type TaskResponse, type TaskSummary } from '@hms/contracts';
import { RequestFailure } from '../api';
import { useProtectedOperation } from '../reservations/operation';

/** Detail and home share the existing per-task operation scope and receipt. */
export function useTaskAction(id: string, task: () => TaskSummary | null, recovered: (value: TaskResponse) => Promise<void>) {
  const action = ref<'complete' | 'assign' | 'cancel' | null>(null);
  const confirmed = ref(false), assigneeId = ref(''), reason = ref('');
  const validationFailure = shallowRef<RequestFailure | null>(null);
  const operation = useProtectedOperation(`task:${id}`, async body => {
    const value = TaskResponseSchema.parse(body);
    action.value = null;
    confirmed.value = false;
    await recovered(value);
    operation.success.value = '操作已确认，任务与当前房态已更新。';
  }, { url: key => `/api/tasks/${id}/operations/${key}`, schema: TaskOperationReceiptSchema });

  async function act(kind: 'claim' | 'start') {
    const value = task();
    if (value) await operation.run(`/api/tasks/${id}/${kind}`, { expectedVersion: value.version }, TaskResponseSchema);
  }
  function choose(kind: 'complete' | 'assign' | 'cancel') {
    action.value = kind;
    confirmed.value = false;
    assigneeId.value = task()?.assignee?.id ?? '';
    reason.value = '';
  }
  function reset() {
    action.value = null;
    confirmed.value = false;
    validationFailure.value = null;
  }
  function setConfirmed(value: boolean) { confirmed.value = value; }
  function setAssigneeId(value: string) { assigneeId.value = value; }
  function setReason(value: string) { reason.value = value; }
  async function submit() {
    const value = task();
    if (!value || !action.value) return;
    const expectedVersion = value.version;
    let body: unknown;
    if (action.value === 'complete') {
      if (!confirmed.value) return;
      body = { expectedVersion, confirmed: true };
    } else if (action.value === 'assign') body = { expectedVersion, assigneeId: assigneeId.value || null };
    else {
      const parsed = TaskCancelSchema.safeParse({ expectedVersion, reason: reason.value });
      if (!parsed.success) {
        validationFailure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', '请填写取消原因，不要填写证件号或联系电话。');
        return;
      }
      body = parsed.data;
    }
    await operation.run(`/api/tasks/${id}/${action.value}`, body, TaskResponseSchema);
  }
  return { operation, action, confirmed, assigneeId, reason, validationFailure, act, choose, reset, setConfirmed, setAssigneeId, setReason, submit };
}

export type TaskActionController = ReturnType<typeof useTaskAction>;
