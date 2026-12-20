<script setup lang="ts">
import type { ReportValue } from '@hms/contracts';
import { metricText } from '../../reports/presentation';
defineProps<{ value: ReportValue }>();
</script>
<template>
    <span class="report-number" :class="{ 'report-zero': value.value === 0 }">{{ metricText(value) }}</span>
    <span v-if="value.value === null" class="report-unknown">
        <span>已知小计 {{ value.knownValue }} · 未登记范围 {{ value.unknownCount }} 项</span>
        <span v-for="reason in value.unknownReasons" :key="reason">{{ reason }}</span>
    </span>
</template>
