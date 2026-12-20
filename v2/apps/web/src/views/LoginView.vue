<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import { useSession } from '../stores/session';
import UatPasswordLogin from '../components/UatPasswordLogin.vue';
import DingTalkLogin from '../components/integrations/DingTalkLogin.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
// Vite removes this branch and the entire dev module graph from production builds.
const DevelopmentLogin = import.meta.env.DEV
  ? defineAsyncComponent(() => import('../dev/DevelopmentLogin.vue'))
  : null;
const store = useSession();
</script>

<template>
  <section class="login-panel">
    <div class="brand-seal" aria-hidden="true">香</div>
    <p class="eyebrow">香海禅寺 · 客房</p>
    <h1>欢迎来到香海禅寺</h1>
    <p class="lead">从容相迎，安心住下。</p>
    <OutcomeNotice v-if="store.problem" :failure="store.problem" />
    <UatPasswordLogin />
    <DingTalkLogin />
    <component :is="DevelopmentLogin" v-if="DevelopmentLogin" />
    <p class="login-motto">静心照料每一次相遇</p>
  </section>
</template>
