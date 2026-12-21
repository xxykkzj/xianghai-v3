<script setup lang="ts">
import { computed } from 'vue';
import { ApprovalIssueSchema, AllocationConflictDetailsSchema, ConflictDetailsSchema, ImportErrorsSchema, StayIssueSchema, StayInstantSchema } from '@hms/contracts';
import ApprovalIssues from './integrations/ApprovalIssues.vue';
import ConflictList from './ConflictList.vue';
import AllocationIssues from './AllocationIssues.vue';
import StayIssues from './stays/StayIssues.vue';
import { validationFields } from '../reservations/field-labels';
import type { RequestFailure } from '../api';
import { displayInstant } from '../stays/time';
const props = defineProps<{ failure: RequestFailure; canReconcile?: boolean }>();
const title = computed(() => props.failure.code === 'RECOVERY_UNAVAILABLE' ? '本机核对记录需处理' : props.failure.code === 'REFRESH_FAILED' ? '已保存，请重新读取资料' : props.failure.kind === 'unknown' ? '结果待核对' : '请求未获准');
const conflicts = computed(() => ConflictDetailsSchema.safeParse(props.failure.details));
const fields = computed(() => validationFields(props.failure.details));
const allocationIssues = computed(() => AllocationConflictDetailsSchema.safeParse(props.failure.details));
const stayIssues = computed(() => StayIssueSchema.array().safeParse(props.failure.details?.['issues']));
const approvalIssues = computed(() => ApprovalIssueSchema.array().safeParse(props.failure.details?.['issues']));
const rowErrors = computed(() => ImportErrorsSchema.safeParse(props.failure.details));
const cardValidityLimit = computed(() => props.failure.code === 'CARD_VALIDITY_INVALID' ? StayInstantSchema.safeParse(props.failure.details?.['maxValidUntil']) : null);
defineEmits<{ reconcile: [] }>();
</script>

<template>
  <section v-if="failure.code !== 'ACCOUNT_PASSWORD_REQUIRED'" class="outcome-notice" :class="failure.kind" role="alert" aria-live="assertive">
    <h2>{{ title }}</h2>
    <p>{{ failure.message }}</p>
    <p v-if="cardValidityLimit?.success">允许的最晚截止：{{ displayInstant(cardValidityLimit.data) }}。请先在必达软件中把实体卡的有效期改到允许的截止时刻，再如实登记；系统不会替您缩短实体卡的有效期。</p>
    <p class="outcome-detail">原因：{{ failure.code }}<span v-if="failure.requestId"> · 核对编号：{{ failure.requestId }}</span></p>
    <ul v-if="fields.length"><li v-for="(field, index) in fields" :key="index">{{ field.field }}：{{ field.message }}</li></ul>
    <ApprovalIssues v-if="approvalIssues.success" :issues="approvalIssues.data" />
    <AllocationIssues v-if="allocationIssues.success" :issues="allocationIssues.data.issues" />
    <StayIssues v-if="stayIssues.success" :issues="stayIssues.data" />
    <ConflictList v-if="conflicts.success" :conflicts="conflicts.data.conflicts" />
    <ul v-if="rowErrors.success"><li v-for="(error, index) in rowErrors.data.errors" :key="index">第 {{ error.rowNumber }} 行 · {{ error.column }}：{{ error.message }}</li></ul>
    <el-button v-if="canReconcile" type="primary" @click="$emit('reconcile')">用原请求核对</el-button>
  </section>
</template>
