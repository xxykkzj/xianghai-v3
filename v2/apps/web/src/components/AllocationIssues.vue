<script setup lang="ts">
import type { AllocationIssue } from '@hms/contracts';
import { roomLabel } from '../ledger/form';
defineProps<{ issues: AllocationIssue[] }>();
</script>
<template>
  <section v-if="issues.length" class="conflict-list" role="alert">
    <h3>请核对这些房间与日期</h3>
    <ul>
      <li v-for="(issue, index) in issues" :key="index">
        <strong v-if="issue.roomNumber">房间 {{ roomLabel({ roomNumber: issue.roomNumber, buildingName: issue.buildingName }) }} · </strong>{{ issue.message }}
        <p v-if="issue.during">{{ issue.during.from }} 至 {{ issue.during.to }}</p>
        <p v-if="issue.reservationReference">关联订单 {{ issue.reservationReference }}</p>
      </li>
    </ul>
  </section>
</template>
