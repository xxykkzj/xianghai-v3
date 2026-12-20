import { createApp, h, ref } from 'vue';
import { ElDrawer, ElPopover } from 'element-plus';
import 'element-plus/theme-chalk/el-drawer.css';
import 'element-plus/theme-chalk/el-overlay.css';
import 'element-plus/theme-chalk/el-popover.css';
import 'element-plus/theme-chalk/el-popper.css';
import KpiStrip from '../../src/components/ui/KpiStrip.vue';
import DetailDrawer from '../../src/components/ui/DetailDrawer.vue';
import HelpTip from '../../src/components/ui/HelpTip.vue';
import RoomState from '../../src/components/RoomState.vue';
import type { RoomState as RoomStateData } from '@hms/contracts';
import type { StatusToken } from '../../src/status/tokens';

const explanation = '人次按客档与订单去重，人晚按客档与北京时间日期去重，房晚按物理房间与日期去重。同日换房不会重复计算同一人的一晚，零晚住宿有人次、没有人晚。';
const states: readonly { state: Exclude<StatusToken, 'verify'>; baseState: RoomStateData['baseState'] }[] = [
    { state: 'available', baseState: 'AVAILABLE' },
    { state: 'held', baseState: 'HELD' },
    { state: 'in-house', baseState: 'IN_HOUSE' },
    { state: 'cleaning', baseState: 'NEEDS_CLEANING' },
    { state: 'closed', baseState: 'CLOSED' },
    { state: 'non-guest', baseState: 'NON_GUEST' },
];
function roomState(baseState: RoomStateData['baseState'], needsVerification: boolean): RoomStateData {
    return { baseState, needsVerification, people: null, occupiedBeds: null, heldBeds: 0, unknownReason: null, verificationReasons: [] };
}
let cleanup: (() => void) | undefined;

export function unmountDesignWidgets() {
    cleanup?.();
    cleanup = undefined;
}

export function mountDesignWidgets() {
    unmountDesignWidgets();
    const container = document.createElement('div');
    container.dataset['testid'] = 'design-widget-host';
    Object.assign(container.style, {
        position: 'fixed', zIndex: '1200', inset: '88px 16px 88px', overflow: 'auto',
        padding: '16px', background: 'var(--temple-surface)',
    });
    document.body.append(container);
    const app = createApp({
        setup() {
            const open = ref(false);
            const showDetails = () => { open.value = true; };
            return () => h('section', { 'aria-label': '设计基础合成组件', 'data-testid': 'design-widgets' }, [
                h('h2', '设计基础合成组件'),
                h(KpiStrip, {
                    items: [
                        { label: '人数待登记', value: null, onClick: showDetails },
                        { label: '今日到达', value: 0 },
                        { label: '今日在住', value: 12, onClick: showDetails },
                    ],
                }),
                h(HelpTip, { title: '完整统计口径' }, () => explanation),
                h('div', { 'data-testid': 'design-state-examples' }, states.map(({ state, baseState }) => h('div', { key: state }, [
                    h('div', { 'data-testid': `widget-state-${state}-base` }, [h(RoomState, { state: roomState(baseState, false) })]),
                    h('div', { 'data-testid': `widget-state-${state}-verified` }, [
                        h(RoomState, { state: roomState(baseState, true) }),
                    ]),
                ]))),
                h(DetailDrawer, {
                    title: '合成数字条明细', modelValue: open.value,
                    'onUpdate:modelValue': (value: boolean) => { open.value = value; },
                }, () => h('div', { 'data-testid': 'design-drawer-content' }, [
                    h('p', '这是合成组件明细，不读取或修改住宿记录。'),
                    h('button', { type: 'button' }, '抽屉内键盘操作'),
                    h(HelpTip, { title: '抽屉内统计口径' }, () => explanation),
                ])),
            ]);
        },
    });
    app.use(ElDrawer);
    app.use(ElPopover);
    app.mount(container);
    cleanup = () => {
        app.unmount();
        container.remove();
    };
}
