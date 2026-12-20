<script setup lang="ts">
import { ref } from 'vue';
import PageHeader from '../components/ui/PageHeader.vue';
import DashboardReport from '../components/reports/DashboardReport.vue';
import UsageReport from '../components/reports/UsageReport.vue';

const active = ref<'dashboard' | 'usage'>('dashboard');
</script>

<template>
    <section class="reports-page">
        <PageHeader title="住宿统计" description="按已保存的住宿记录核对指标、明细与导出。" />
        <el-tabs v-model="active" aria-label="住宿统计类型">
            <el-tab-pane label="当日概况" name="dashboard">
                <DashboardReport v-if="active === 'dashboard'" />
            </el-tab-pane>
            <el-tab-pane label="区间统计" name="usage">
                <UsageReport v-if="active === 'usage'" />
            </el-tab-pane>
        </el-tabs>
    </section>
</template>

<style scoped>
.reports-page { min-width: 0; }
.reports-page :deep(.el-tabs__content) { overflow: visible; }
</style>
