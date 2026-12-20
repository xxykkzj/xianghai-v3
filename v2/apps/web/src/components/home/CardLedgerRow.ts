import { h, type FunctionalComponent } from 'vue';
import { ElButton } from 'element-plus';
import type { CardBatch } from '@hms/contracts';
import { departureRooms, roomLabel, roomOccupancyLabel } from '../../ledger/form';
import { batchBadges, remainingCards } from '../../ledger/status';
import { statusTokens } from '../../status/tokens';

type Props = { batch: CardBatch; canManage: boolean; writeBlocked: boolean };
type Emits = { detail: () => void; collect: () => void };

export const CardLedgerRow: FunctionalComponent<Props, Emits> = ({ batch, canManage, writeBlocked }, { emit }) => {
  const remaining = remainingCards(batch);
  const rooms = batch.rooms.map(room => {
    const occupancy = roomOccupancyLabel(room);
    return { linkId: room.linkId, departed: room.departed, occupancy, label: roomLabel(room) + (occupancy ? `（${occupancy}）` : '') };
  });
  const location = rooms.map(room => room.label).join('、') || batch.teamName;
  const headcount = batch.headcount === null ? '' : `${batch.headcount} 人`;
  const context = [location, headcount].filter(Boolean).join(' · ');
  const hasOccupancy = rooms.some(room => room.occupancy);
  const contextNode = context && h('span', { class: 'ledger-row-context', title: context }, rooms.length ? [
    rooms.map((room, index) => [
      index > 0 && '、',
      h('span', { key: room.linkId, class: { muted: room.departed } }, room.label),
    ]),
    headcount && ' · ' + headcount,
  ] : context);
  const badges = batchBadges(batch);
  const collectLabel = remaining > 0 ? '收回' : departureRooms(batch).length ? '离店与注销'
    : !batch.markedDisabledInLock ? '补记注销' : '';

  return h('li', { class: 'ledger-row', 'data-testid': `ledger-batch-${batch.id}` }, [
    h('button', {
      class: ['ledger-row-detail', { 'has-room-status': hasOccupancy }], type: 'button', 'aria-haspopup': 'dialog',
      'aria-label': `查看批次详情：${[batch.recipientName, context, ...badges.map(badge => badge.label)].filter(Boolean).join(' · ')}`,
      onClick: () => emit('detail'),
    }, [
      h('span', { class: 'ledger-row-recipient' }, [
        h('strong', { title: batch.recipientName }, batch.recipientName),
        !hasOccupancy && context && h('span', { 'aria-hidden': 'true' }, '·'),
        !hasOccupancy && contextNode,
      ]),
      h('span', { class: 'ledger-row-badges' }, badges.map(({ state, label }) =>
        h('span', { class: 'ledger-row-badge', style: statusTokens[state], key: label }, label === '逾期未收' ? '逾期' : label),
      )),
      hasOccupancy && contextNode,
    ]),
    h('span', { class: 'ledger-row-summary' }, [
      h('span', `未收 ${remaining} / 共 ${batch.cardCount} 张`),
      h('span', { 'aria-hidden': 'true' }, '·'),
      h('time', { datetime: batch.expiresOn, class: { 'danger-text': batch.status === 'overdue' } }, batch.expiresOn),
    ]),
    canManage && collectLabel && h(ElButton, {
      class: 'ledger-row-collect', size: 'small', type: remaining > 0 ? 'primary' : '',
      disabled: writeBlocked, onClick: () => emit('collect'),
    }, () => collectLabel),
  ]);
};

CardLedgerRow.props = ['batch', 'canManage', 'writeBlocked'];
CardLedgerRow.emits = ['detail', 'collect'];
