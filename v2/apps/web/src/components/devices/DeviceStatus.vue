<script setup lang="ts">
import type { Device } from '@hms/contracts';
import { adapterLabels, deviceConnectionText } from '../../devices/presentation';
import { displayInstant } from '../../stays/time';
defineProps<{ device: Device; uncertain: boolean }>();
</script>
<template>
<div class="device-status">
    <p :class="device.online && !uncertain && device.state === 'ACTIVE' ? 'success-notice' : 'verification-note'">{{ deviceConnectionText(device, uncertain) }}</p>
    <p>门锁适配器：{{ adapterLabels[device.adapterState] }} · 桥接程序版本 {{ device.programVersion }}</p>
    <p>最近心跳：{{ displayInstant(device.lastSeenAt) }}</p>
    <p v-if="device.state === 'REVOKED'">吊销时间：{{ displayInstant(device.revokedAt) }}</p>
    <p v-else-if="!device.online" class="muted">桥接程序尚未连接或心跳超过一分钟；请核对前台电脑与网络。需要时可由管理员在楼栋设置中切换人工登记。</p>
</div>
</template>
<style scoped>
.device-status p { overflow-wrap: anywhere; }
</style>
