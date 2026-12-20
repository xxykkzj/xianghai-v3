<script setup lang="ts">
import { roomLabel } from '../../ledger/form';
import { nextTick, onMounted, ref } from 'vue';
import type { CardRiskSnapshot } from '@hms/contracts';
import { displayInstant } from '../../stays/time';
const props = defineProps<{ risk: CardRiskSnapshot; confirmed: boolean; stale: boolean; disabled: boolean; requestId?: string | undefined; actionLabel?: string }>();
const emit = defineEmits<{ 'update:confirmed': [value: boolean]; confirm: []; cancel: [] }>();
const panel = ref<HTMLElement | null>(null);
const actions = { ALLOCATE: '分房', WALK_IN: '散客一步入住', TEAM_ADD: '团队加房', MOVE: '换房', CHECK_IN: '办理入住' };
onMounted(async () => { await nextTick(); panel.value?.focus({ preventScroll: true }); panel.value?.scrollIntoView({ block: 'start' }); });
</script>
<template>
<section ref="panel" tabindex="-1" class="inventory-panel card-risk-confirmation" data-testid="card-risk-confirmation" aria-label="房卡风险核对">
    <h2>继续{{ actionLabel ?? actions[risk.action] }}前，请核对旧卡与设备结果</h2>
    <p v-if="stale" class="verification-note" role="alert">房卡或房间情况已经变化。以下是新的风险清单，请重新逐项核对并勾选，原确认不再适用。</p>
    <p>未收回的卡在有效期内仍可能开门。这里的确认不会收回、注销或使实体卡失效，也不会把未知制卡结果变为成功。</p>
    <article v-for="room in risk.rooms" :key="room.roomId" class="risk-room" :data-testid="'card-risk-room-' + room.roomId">
        <h3>房间 {{ roomLabel(room) }}</h3>
        <p v-if="room.occupied" class="verification-note">同房仍有人在住，不能按整间房办理门锁退房。</p>
        <p class="risk-remedy">{{ room.remedy }}</p>
        <ul v-if="room.batches?.length">
            <li v-for="batch in room.batches" :key="batch.batchId">
                领卡人 {{ batch.recipientName ?? '未登记' }} · 旧批次未收 {{ batch.outstanding }} 张 · 到期日 {{ batch.expiresOn }}
                <details><summary>核对批次编号</summary><p>{{ batch.batchId }}</p></details>
            </li>
        </ul>
        <ul v-if="room.cards.length">
            <li v-for="card in room.cards" :key="card.id">
                <strong>{{ card.state === 'LOST' ? '遗失卡' : '未收回的已发卡' }}</strong>
                <p>卡面印刷号码：{{ card.printedCardNumber ?? '未登记' }} · 芯片序列号：{{ card.chipSerial ?? '未登记' }}</p>
                <p>有效期 {{ displayInstant(card.validFrom) }} 至 {{ displayInstant(card.validUntil) }}</p>
                <p v-if="card.returnRequiredAt">已列为待收回 · {{ displayInstant(card.returnRequiredAt) }}</p>
                <details><summary>核对原记录编号</summary><p>卡记录 {{ card.id }} · 原住宿段 {{ card.stayId }}</p></details>
            </li>
        </ul>
        <ul v-if="room.unboundCards.length">
            <li v-for="card in room.unboundCards" :key="card.commandId + ':' + card.ordinal">
                <strong>已写入但尚未关联住宿的实体卡</strong><p>芯片序列号：{{ card.chipSerial }} · 卡面号不能由芯片号推断。</p>
                <p>有效期 {{ displayInstant(card.validFrom) }} 至 {{ displayInstant(card.validUntil) }}</p>
                <details><summary>核对设备记录编号</summary><p>制卡命令 {{ card.commandId }} · 第 {{ card.ordinal + 1 }} 张</p><p v-if="card.bindingError">关联错误代码 {{ card.bindingError }}</p></details>
            </li>
        </ul>
        <ul v-if="room.commands.length">
            <li v-for="command in room.commands" :key="command.id">
                <strong>{{ command.state === 'CLAIMED' ? '制卡命令已领取，尚未确认结果' : '制卡结果未知' }}</strong>
                <p>可能已有卡片写入，请先核对实体卡；系统不会自动重发。</p>
                <p v-if="command.validFrom && command.validUntil">请求有效期 {{ displayInstant(command.validFrom) }} 至 {{ displayInstant(command.validUntil) }}</p>
                <p v-else>请求有效期待核对。</p><details><summary>核对命令编号</summary><p>{{ command.id }}</p></details>
            </li>
        </ul>
    </article>
    <p v-if="requestId" class="muted">本次核对编号：{{ requestId }}</p>
    <label class="checkbox-label"><input type="checkbox" :checked="confirmed" :disabled="disabled" @change="emit('update:confirmed', ($event.target as HTMLInputElement).checked)" />已逐项核对 {{ risk.rooms.map(roomLabel).join('、') }} 的房卡风险和补救办法，仍确认本次{{ actionLabel ?? actions[props.risk.action] }}</label>
    <div class="form-actions"><el-button type="primary" :disabled="disabled || !confirmed" @click="emit('confirm')">确认风险并继续{{ actionLabel ?? actions[risk.action] }}</el-button><el-button :disabled="disabled" @click="emit('cancel')">返回修改，暂不继续</el-button></div>
</section>
</template>
<style scoped>
.card-risk-confirmation { min-width: 0; }
.risk-room { padding: 1rem 0; border-top: 1px solid var(--line, #ddd); }
p, h2, h3, li, label { overflow-wrap: anywhere; }
ul { padding-left: 1.2rem; }
li { margin: 1rem 0; }
.checkbox-label { align-items: flex-start; margin: 1rem 0; }
</style>
