<script setup lang="ts">
import type { RoomStateSchema } from '@hms/contracts';
import { stateLabels } from '../inventory/presentation';
import { roomStatusTokens } from '../status/tokens';
import StatusBadge from './ui/StatusBadge.vue';
defineProps<{ state: ReturnType<typeof RoomStateSchema.parse> }>();
</script>
<template>
  <span class="room-state-group" :class="{ 'room-state-needs-verification': state.needsVerification }">
    <StatusBadge class="room-state" :state="roomStatusTokens[state.baseState]" :label="stateLabels[state.baseState] ?? state.baseState" />
    <StatusBadge v-if="state.needsVerification" class="verification-tag" state="verify" label="待核对" />
  </span>
</template>
