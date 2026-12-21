<script setup lang="ts" generic="Row extends object">
import { computed, nextTick, ref, useId, watch, type Directive, type VNodeChild } from 'vue';
import { ElTable, ElTableColumn } from 'element-plus';
import type { DataTableCell, DataTableColumn, DataTableRowAttrs } from './data-table';

const props = withDefaults(defineProps<{
  columns: readonly DataTableColumn[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  rowAttrs?: DataTableRowAttrs<Row>;
  loading?: boolean;
  hasMore?: boolean;
  ariaLabel?: string;
  loadMoreLabel?: string;
  emptyText?: string;
  actionsWidth?: number | string;
  actionsMinWidth?: number | string;
}>(), { loading: false, hasMore: false, ariaLabel: '记录列表', loadMoreLabel: '加载更多', emptyText: '暂无记录。' });
const emit = defineEmits<{ 'row-click': [row: Row]; 'load-more': [] }>();
const slots = defineSlots<{
  cell?: (props: DataTableCell<Row>) => VNodeChild;
  selection?: (props: { row: Row }) => VNodeChild;
  actions?: (props: { row: Row }) => VNodeChild;
  expand?: (props: { row: Row }) => VNodeChild;
  toolbar?: () => VNodeChild;
  empty?: () => VNodeChild;
}>();
const data = computed(() => [...props.rows]);
const expanded = ref<string[]>([]);
const toggles = new Map<string, HTMLButtonElement>();
const id = useId();
const detailId = (row: Row) => `${id}-detail-${props.rowKey(row)}`;
const actionDimensions = computed(() => {
  const result: Pick<DataTableColumn, 'width' | 'minWidth'> = {};
  if (props.actionsWidth !== undefined) result.width = props.actionsWidth;
  if (props.actionsMinWidth !== undefined) result.minWidth = props.actionsMinWidth;
  else if (props.actionsWidth === undefined) result.minWidth = 100;
  return result;
});
watch(() => props.rows, rows => {
  const keys = new Set(rows.map(props.rowKey));
  expanded.value = expanded.value.filter(key => keys.has(key));
});
function toggle(row: Row) {
  const key = props.rowKey(row);
  expanded.value = expanded.value.includes(key) ? expanded.value.filter(value => value !== key) : [...expanded.value, key];
}
function setToggle(row: Row, element: unknown) {
  if (element instanceof HTMLButtonElement) toggles.set(props.rowKey(row), element);
  else toggles.delete(props.rowKey(row));
}
async function close(row: Row, event: KeyboardEvent) {
  if (!expanded.value.includes(props.rowKey(row))) return;
  event.preventDefault(); event.stopPropagation();
  toggle(row);
  await nextTick();
  toggles.get(props.rowKey(row))?.focus({ preventScroll: true });
}
function rowClick(row: Row, _column: unknown, event: MouseEvent) {
  // A link or independent control keeps its own navigation/write behavior.
  if (event.target instanceof Element && event.target.closest('a,button,input,select,textarea,[role="button"],[role="checkbox"]')) return;
  emit('row-click', row);
}
function value(row: Row, column: DataTableColumn): string {
  const result: unknown = Reflect.get(row, column.key);
  return typeof result === 'string' || typeof result === 'number' ? String(result) : '';
}
function dimensions(column: DataTableColumn): Pick<DataTableColumn, 'width' | 'minWidth'> {
  const result: Pick<DataTableColumn, 'width' | 'minWidth'> = {};
  if (column.width !== undefined) result.width = column.width;
  if (column.minWidth !== undefined) result.minWidth = column.minWidth;
  return result;
}
// ElTable has no row-attrs hook. Attach only data/ARIA/id attributes to its real tr,
// from the first business cell; no duplicate row or interactive wrapper is created.
const attached = new WeakMap<HTMLElement, string[]>();
function attach(element: HTMLElement, attrs: Record<string, string> | undefined) {
  const row = element.closest('tr.el-table__row');
  if (!row) return;
  for (const key of attached.get(element) ?? []) row.removeAttribute(key);
  const keys: string[] = [];
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (key === 'id' || key.startsWith('data-') || key.startsWith('aria-')) {
      row.setAttribute(key, value); keys.push(key);
    }
  }
  attached.set(element, keys);
}
const vRowAttrs: Directive<HTMLElement, Record<string, string> | undefined> = {
  mounted: (element, binding) => attach(element, binding.value),
  updated: (element, binding) => attach(element, binding.value),
};
</script>

<template>
  <section class="data-table" :aria-label="ariaLabel" :aria-busy="loading">
    <div v-if="slots.toolbar || loading" class="data-table-toolbar">
      <slot name="toolbar" /><span v-if="loading" role="status">正在读取…</span>
    </div>
    <ElTable :data="data" :row-key="rowKey" :expand-row-keys="expanded" :preserve-expanded-content="true" size="small" :empty-text="emptyText" @row-click="rowClick">
      <ElTableColumn v-if="slots.expand" type="expand" width="1" class-name="data-table-native-expand" label-class-name="data-table-native-expand">
        <template #default="{ row }">
          <div :id="detailId(row)" class="data-table-detail" @click.stop @keydown.esc="close(row, $event)"><slot name="expand" :row="row" /></div>
        </template>
      </ElTableColumn>
      <ElTableColumn v-if="slots.selection" width="44" label="选择" class-name="data-table-selection">
        <template #default="{ row }"><div @click.stop><slot name="selection" :row="row" /></div></template>
      </ElTableColumn>
      <ElTableColumn v-for="(column, index) in columns" :key="column.key" :label="column.label" v-bind="dimensions(column)" :class-name="column.mobile ? 'data-table-primary' : 'data-table-secondary'">
        <template #default="{ row }">
          <div v-row-attrs="index === 0 ? rowAttrs?.(row) : undefined" class="data-table-cell"><span class="data-table-mobile-label">{{ column.label }}</span><div class="data-table-value"><slot name="cell" :row="row" :column="column">{{ value(row, column) }}</slot></div></div>
        </template>
      </ElTableColumn>
      <ElTableColumn v-if="slots.actions" label="操作" v-bind="actionDimensions" class-name="data-table-actions"><template #default="{ row }"><div @click.stop><slot name="actions" :row="row" /></div></template></ElTableColumn>
      <ElTableColumn v-if="slots.expand" label="详情" width="68" class-name="data-table-toggle"><template #default="{ row }"><button :ref="element => setToggle(row, element)" type="button" class="data-table-expand" :aria-expanded="expanded.includes(rowKey(row))" :aria-controls="detailId(row)" @click.stop="toggle(row)" @keydown.esc="close(row, $event)">{{ expanded.includes(rowKey(row)) ? '收起' : '展开' }}</button></template></ElTableColumn>
      <template #empty><slot name="empty">{{ emptyText }}</slot></template>
    </ElTable>
    <div v-if="hasMore" class="data-table-footer"><el-button :loading="loading" :disabled="loading" @click="emit('load-more')">{{ loadMoreLabel }}</el-button></div>
  </section>
</template>

<style scoped>
.data-table { min-width: 0; color: var(--temple-ink); }
.data-table-toolbar { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; margin-bottom: var(--space-2); }
.data-table-toolbar [role="status"] { color: var(--temple-muted); font-size: 13px; }
.data-table :deep(.el-table) { --el-table-header-text-color: var(--temple-ink); --el-table-text-color: var(--temple-ink); --el-table-header-bg-color: var(--temple-paper); --el-table-border-color: var(--temple-line); }
.data-table :deep(.el-table__cell) { padding: 4px 0; }
.data-table :deep(.cell) { padding: 0 8px; line-height: 20px; }
/* Keep this 1px desktop cell aligned with ElTable's matching colgroup column.
   Hiding the td itself shifts selection/actions into the preceding column. */
.data-table :deep(.data-table-native-expand) { padding: 0; }
.data-table :deep(.data-table-native-expand .cell) { display: none; padding: 0; }
.data-table-cell, .data-table-value { min-width: 0; }
.data-table-value { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.data-table-mobile-label { display: none; }
.data-table :deep(.el-button) { min-height: 28px; height: 28px; padding: 4px 8px; }
.data-table-expand { display: inline-flex; align-items: center; justify-content: center; vertical-align: middle; color: var(--temple-blue); background: transparent; border: 1px solid var(--temple-line); border-radius: 4px; min-height: 28px; height: 28px; padding: 2px 6px; font: inherit; line-height: 20px; cursor: pointer; }
.data-table-expand:focus-visible { outline: 2px solid var(--temple-blue); outline-offset: 2px; }
.data-table-detail { padding: var(--space-3); white-space: normal; overflow-wrap: anywhere; }
.data-table-detail :deep(p + p) { margin-top: var(--space-1); }
.data-table-footer { margin-top: var(--space-3); }
@media (min-width: 768px) {
  /* Selection uses the same compact control height as the row actions.
     Leave mobile touch targets and checkboxes in expanded editors unchanged. */
  .data-table :deep(td.data-table-selection .el-checkbox) { height: 28px; vertical-align: middle; }
}
@media (max-width: 767px) {
  .data-table :deep(.el-table__header-wrapper), .data-table :deep(colgroup), .data-table :deep(.data-table-secondary), .data-table :deep(.el-scrollbar__bar) { display: none; }
  .data-table :deep(.el-table__inner-wrapper), .data-table :deep(.el-table__body-wrapper), .data-table :deep(.el-scrollbar__wrap), .data-table :deep(.el-scrollbar__view) { width: 100% !important; min-width: 0 !important; overflow-x: hidden; }
  .data-table :deep(.el-table__body) { display: block; width: 100% !important; min-width: 0 !important; }
  .data-table :deep(tbody) { display: block; width: 100%; }
  .data-table :deep(tbody > tr:not(.el-table__row)) { display: block; width: 100%; }
  .data-table :deep(.el-table__empty-block) { width: 100% !important; min-width: 0; }
  .data-table :deep(.el-table__empty-text) { width: 100%; padding: 8px; }
  .data-table :deep(tr.el-table__row) { display: flex; flex-wrap: wrap; width: 100%; padding: 8px 0; border-bottom: 1px solid var(--temple-line); }
  .data-table :deep(.el-table__row > td) { display: block; border: 0; min-width: 0; }
  .data-table :deep(.el-table__row > td.data-table-secondary), .data-table :deep(.el-table__row > td.data-table-native-expand) { display: none; }
  .data-table :deep(td.data-table-primary) { flex: 0 0 100%; width: 100% !important; }
  .data-table :deep(td.data-table-selection), .data-table :deep(td.data-table-actions), .data-table :deep(td.data-table-toggle) { flex: 0 1 auto; }
  .data-table-cell { display: grid; grid-template-columns: 7em minmax(0, 1fr); gap: 8px; }
  .data-table-mobile-label { display: block; color: var(--temple-muted); }
  .data-table-value { white-space: normal; overflow-wrap: anywhere; }
  .data-table :deep(.el-table__expanded-cell) { display: block; width: 100%; padding: 0; }
  .data-table-detail { padding: 8px; }
}
</style>
