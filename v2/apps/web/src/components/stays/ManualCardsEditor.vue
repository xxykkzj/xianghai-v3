<script setup lang="ts">
import { emptyManualCard, type ManualCardForm } from '../../stays/card-form';
const cards = defineModel<ManualCardForm[]>({ required: true });
defineProps<{ disabled?: boolean; replacementOptions?: readonly { id: string; label: string }[] }>();
</script>
<template>
  <fieldset :disabled="disabled" class="manual-card-editor"><legend>人工房卡登记</legend>
    <p class="verification-note">请先在必达软件完成制卡，再逐张核对卡面印刷号码和有效期。此处只登记实际办理结果，不操作门锁。</p>
    <p class="muted">输入 31 将保存为 NO.000031。卡面号与设备芯片序列号分别记录，不能互相替代。每张卡按线下实际选择新制或增制，两种方式都不会使旧卡失效。</p>
    <article v-for="(card, index) in cards" :key="card.localId" class="manual-card-row">
      <div class="roster-heading"><h3>第 {{ index + 1 }} 张卡</h3><el-button @click="cards.splice(index, 1)">移除这张登记</el-button></div>
      <div class="reservation-fields"><label>卡面印刷号码<input v-model="card.printedCardNumber" maxlength="9" autocomplete="off" placeholder="31 或 NO.000031" required /></label>
        <label>制卡方式（按实际操作）<select v-model="card.issueKind"><option value="NEW">新制</option><option value="COPY">增制</option></select></label>
        <label>有效期开始（北京时间）<input v-model="card.validFrom" type="datetime-local" required /></label><label>有效期结束（北京时间）<input v-model="card.validUntil" type="datetime-local" required /></label>
        <label v-if="replacementOptions?.length">本次替换的原卡<select v-model="card.replacesCardId"><option value="">没有替换原卡</option><option v-for="old in replacementOptions" :key="old.id" :value="old.id">{{ old.label }}</option></select></label>
      </div><label class="checkbox-label"><input v-model="card.confirmedPrepared" type="checkbox" />已在必达软件完成制卡并核对有效期</label>
    </article>
    <el-button @click="cards.push(emptyManualCard())">再登记一张卡</el-button>
  </fieldset>
</template>
