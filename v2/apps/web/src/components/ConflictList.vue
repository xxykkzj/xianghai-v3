<script setup lang="ts">
import type { ConflictSchema } from '@hms/contracts';
defineProps<{ conflicts: ReturnType<typeof ConflictSchema.parse>[] }>();
</script>
<template><div class="conflict-list" role="alert"><h3>请先处理冲突记录</h3><ul><li v-for="conflict in conflicts" :key="`${conflict.reservationId}-${conflict.from}`"><strong>订单 {{ conflict.reservationNumber }}</strong><p>{{ conflict.from }} 至 {{ conflict.to }} · {{ conflict.reason }}</p></li></ul></div></template>
