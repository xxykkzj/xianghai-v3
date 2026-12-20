<script setup lang="ts">
import type { KeyCard } from '@hms/contracts';
import { legacyCardNumber } from '../../stays/card-identity';
defineProps<{ card: KeyCard }>();
</script>
<template>
  <div class="card-identity">
    <p data-testid="printed-card-number">卡面号：{{ card.printedCardNumber ?? '未登记' }}</p>
    <p v-if="card.chipSerial !== null" data-testid="chip-serial">芯片序列号：{{ card.chipSerial }}</p>
    <p v-if="legacyCardNumber(card) !== null" class="muted" data-testid="legacy-card-number">旧记录号：{{ legacyCardNumber(card) }}（类型未确认，不作为卡面号或芯片号）</p>
  </div>
</template>
<style scoped>
.card-identity { overflow-wrap: anywhere; }
</style>
