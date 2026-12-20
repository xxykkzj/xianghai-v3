<script setup lang="ts">
import type {RoomCheckoutImpactSchema} from '@hms/contracts';
defineProps<{impact:ReturnType<typeof RoomCheckoutImpactSchema.parse>}>();
</script>
<template><div v-if="impact.otherStayCardCount||impact.unboundCardCount" class="verification-note" role="alert" data-testid="room-checkout-impact">
<p v-if="impact.otherStayCardCount">本房还有 {{impact.otherStayCardCount}} 张其他住宿已做好的卡，可能包括未来预约。整房退房后也会失效，需要重新制卡。</p>
<p v-if="impact.unboundCardCount">本房还有 {{impact.unboundCardCount}} 张尚未绑定住宿的实物卡，整房退房也会使这些卡失效，请核对实际持卡情况。</p>
<p>请先核对上述影响，再明确确认。也可暂不选择设备处理，保留待办并逐张核对房卡。</p>
</div></template>
<style scoped>p{overflow-wrap:anywhere}</style>
