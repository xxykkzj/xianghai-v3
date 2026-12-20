<script setup lang="ts">
import type { ApprovalIssue } from '@hms/contracts';
defineProps<{ issues: ApprovalIssue[] }>();
const fields: Record<string, string> = {
    startDate: '开始日期',
    lastNight: '最后一晚',
    duration: '住宿时长',
    name: '姓名',
    document: '证件',
    gender: '性别',
    phone: '电话',
    referrer: '推荐人',
    template: '审批模板',
};
</script>
<template>
    <ul v-if="issues.length" class="roster-warning-list">
        <li v-for="(issue, index) in issues" :key="`${issue.rowId}:${issue.code}:${index}`">
            <strong v-if="issue.originalRowNumber">原第 {{ issue.originalRowNumber }} 行 · </strong
            ><span v-if="issue.field">{{ fields[issue.field] }}：</span>{{ issue.message
            }}<span v-if="issue.blocks === 'ASSIGN_MEMBER'">（只阻止此人分房）</span
            ><span v-else-if="issue.blocks === 'CREATE'">（建单前需处理）</span>
        </li>
    </ul>
</template>
