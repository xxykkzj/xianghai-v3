import { createApp, h, ref, type App } from 'vue';
import { ElButton } from 'element-plus';
import DataTable from '../../src/components/ui/DataTable.vue';
import type { DataTableColumn } from '../../src/components/ui/data-table';

interface Row { id: string; room: string; type: string; status: string; description: string }
const columns: DataTableColumn[] = [
  { key: 'room', label: '房号', minWidth: 120, mobile: true },
  { key: 'type', label: '类型', width: 100, mobile: true },
  { key: 'status', label: '状态', width: 100, mobile: true },
  { key: 'description', label: '完整说明', minWidth: 180 },
];
let app: App | null = null;
let container: HTMLDivElement | null = null;
export function unmountDataTable() { app?.unmount(); app = null; container?.remove(); container = null; }
export function mountDataTable() {
  unmountDataTable();
  container = document.createElement('div'); container.dataset.testid = 'data-table-fixture';
  container.style.padding = '24px'; document.body.append(container);
  app = createApp({ setup() {
    const all = Array.from({ length: 16 }, (_, index): Row => ({ id: crypto.randomUUID(), room: `合成房${index + 1}`, type: '巡房', status: '待处理', description: `合成记录${index + 1}的完整长说明，保持后端返回顺序并在展开区域展示。` }));
    const rows = ref(all.slice(0, 15));
    const selected = ref<string[]>([]); const clicks = ref(0); const actions = ref(0); const last = ref(''); const hasMore = ref(true);
    return () => h('main', [
      h('h1', '共享表格合成组件'),
      h('p', { 'data-testid': 'table-observations' }, `行点击 ${clicks.value} · 独立动作 ${actions.value} · 已选择 ${selected.value.length} · 原编号 ${last.value}`),
      h(ElButton, { onClick: () => { rows.value = rows.value.map(row => ({ ...row, status: '已刷新' })); } }, () => '替换同编号快照'),
      h(DataTable<Row>, {
        columns, rows: rows.value, rowKey: row => row.id,
        rowAttrs: row => ({ 'data-testid': 'synthetic-table-row', 'data-record-id': row.id }),
        ariaLabel: '合成记录', hasMore: hasMore.value,
        'onRow-click': row => { clicks.value++; last.value = row.id; },
        'onLoad-more': () => { rows.value = [...rows.value, all[15]!]; hasMore.value = false; },
      }, {
        selection: ({ row }: { row: Row }) => h('input', { type: 'checkbox', 'aria-label': `选择${row.room}`, checked: selected.value.includes(row.id), onChange: (event: Event) => { const checked = (event.target as HTMLInputElement).checked; selected.value = checked ? [...selected.value, row.id] : selected.value.filter(id => id !== row.id); } }),
        actions: ({ row }: { row: Row }) => h(ElButton, { onClick: () => { actions.value++; last.value = row.id; } }, () => `核对${row.room}`),
        expand: ({ row }: { row: Row }) => [h('p', row.description), h('p', { class: 'identifier' }, row.id), h('label', ['仅组件夹具草稿', h('input', { 'aria-label': `${row.room}仅组件夹具草稿`, defaultValue: '' })])],
      }),
    ]);
  } });
  app.component('el-button', ElButton); app.mount(container);
}
