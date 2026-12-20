<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import StayHistorySearch from '../components/people/StayHistorySearch.vue';
import { useSession } from '../stores/session';

const session = useSession();
</script>

<template>
  <section>
    <PageHeader title="入住历史查询" />
    <StayHistorySearch :key="session.epoch" />
  </section>
</template>
