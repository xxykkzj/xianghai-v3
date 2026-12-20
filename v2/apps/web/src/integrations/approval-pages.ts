import { onScopeDispose, ref, shallowRef, watch } from 'vue';
import { ApprovalsResponseSchema, type ApprovalSummary } from '@hms/contracts';
import { useSession } from '../stores/session';
import { useLatestRead } from './read';

export interface ApprovalFilters { state: string; attention: boolean }

export function useApprovalPages() {
  const reader = useLatestRead(ApprovalsResponseSchema), session = useSession(), epoch = session.epoch;
  const rows = shallowRef<ApprovalSummary[]>([]), next = ref<string | null>(null), succeeded = ref(false);
  let alive = true, generation = 0, applied: ApprovalFilters = { state: '', attention: false };
  const active = (current: number) => alive && current === generation && session.epoch === epoch && session.has('approvals.read');
  function clear() {
    ++generation;
    rows.value = [];
    next.value = null;
    succeeded.value = false;
  }
  async function load(append: boolean): Promise<void> {
    const current = ++generation;
    const query = new URLSearchParams({ limit: '50' });
    if (applied.state) query.set('state', applied.state);
    if (applied.attention) query.set('needsAttention', 'true');
    if (append && next.value) query.set('cursor', next.value);
    if (!append) { rows.value = []; next.value = null; succeeded.value = false; }
    if (!active(current)) return;
    const data = await reader.load(`/api/approvals?${query}`);
    if (!data || !active(current)) return;
    const byId = new Map((append ? rows.value : []).map(row => [row.id, row]));
    for (const row of data.approvals) byId.set(row.id, row);
    rows.value = [...byId.values()];
    next.value = data.nextCursor;
    succeeded.value = true;
  }
  async function search(filters: ApprovalFilters) { applied = { ...filters }; await load(false); }
  async function more() { if (next.value && !reader.loading.value) await load(true); }
  watch(() => session.epoch, clear, { flush: 'sync' });
  onScopeDispose(() => { alive = false; clear(); });
  return { ...reader, rows, next, succeeded, search, more };
}
