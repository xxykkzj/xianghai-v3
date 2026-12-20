<script setup lang="ts">
import type { StayIssue } from '@hms/contracts';
defineProps<{ issues: readonly StayIssue[] }>();
</script>
<template><section v-if="issues.length" role="alert" class="conflict-list"><h3>请核对这些住宿安排</h3><ul><li v-for="(issue,index) in issues" :key="index"><p>{{ issue.message }}</p><p v-if="issue.reservationReference || issue.during"><RouterLink v-if="issue.reservationReference && issue.reservationId" :to="`/reservations/${issue.reservationId}`">订单 {{ issue.reservationReference }}</RouterLink><span v-else-if="issue.reservationReference">订单 {{ issue.reservationReference }}</span><span v-if="issue.during">{{ issue.reservationReference ? ' / ' : '' }}{{ issue.during.from }} 至 {{ issue.during.to }}</span></p><small class="muted">{{ issue.code }}</small></li></ul></section></template>
