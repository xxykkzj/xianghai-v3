import { onScopeDispose, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import { useSession } from '../stores/session';

interface SearchReader<Query, Page> {
  value: ShallowRef<Page | null>;
  loading: Ref<boolean>;
  search: (input: Query) => Promise<void>;
}

/** Accumulate accepted private POST search pages without storing search terms. */
export function useSearchPages<Query extends object, Page, Row extends { id: string }>(
  reader: SearchReader<Query, Page>,
  items: (page: Page) => readonly Row[],
  cursor: (page: Page) => string | null,
  canRead: () => boolean,
) {
  const session = useSession(), epoch = session.epoch;
  const rows = shallowRef<Row[]>([]), next = ref<string | null>(null), succeeded = ref(false);
  let alive = true, generation = 0, applied: Query | null = null;
  const active = (current: number) => alive && generation === current && session.epoch === epoch && canRead();
  function clear() {
    ++generation;
    rows.value = [];
    next.value = null;
    succeeded.value = false;
    applied = null;
  }
  async function read(input: Query, append: boolean): Promise<boolean> {
    const current = ++generation;
    if (!append) {
      rows.value = [];
      next.value = null;
      succeeded.value = false;
    }
    if (!active(current)) return false;
    // Existing readers return void and separately publish only their accepted result.
    await reader.search(input);
    if (!active(current)) return false;
    const page = reader.value.value;
    if (!page) return false;
    const byId = new Map((append ? rows.value : []).map(row => [row.id, row]));
    for (const row of items(page)) byId.set(row.id, row);
    rows.value = [...byId.values()];
    next.value = cursor(page);
    succeeded.value = true;
    return true;
  }
  async function search(input: Query): Promise<boolean> {
    applied = { ...input };
    return read(applied, false);
  }
  async function more(): Promise<boolean> {
    if (!applied || !next.value || reader.loading.value) return false;
    return read({ ...applied, after: next.value }, true);
  }
  watch(() => session.epoch, clear, { flush: 'sync' });
  onScopeDispose(() => { alive = false; clear(); });
  return { rows, next, succeeded, search, more };
}
