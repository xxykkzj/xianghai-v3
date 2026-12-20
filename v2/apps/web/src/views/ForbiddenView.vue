<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
</script>
<template>
  <section class="welcome-panel" role="alert">
    <PageHeader title="当前岗位无权查看此页面" description="当前岗位没有此项权限。请联系住宿管理员核对您的岗位。" />
    <p class="outcome-detail">原因：FORBIDDEN</p>
    <RouterLink to="/" class="text-link">返回工作台 →</RouterLink>
  </section>
</template>
