<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { SessionResponseSchema, UatPasswordConfigSchema, AccountConfigSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { accountReturnPath } from '../route-access';
import { useSession } from '../stores/session';
import OutcomeNotice from './OutcomeNotice.vue';
const configured = ref(false), username = ref(''), password = ref(''), busy = ref(false);
const failure = ref<RequestFailure | null>(null);
const session = useSession(), router = useRouter(), route = useRoute(), controller = new AbortController();
let active = true;
let loginEndpoint = '/api/auth/uat-password/login';
onMounted(async () => {
  try {
    const formal = await request('/api/auth/password/config', AccountConfigSchema, { signal: controller.signal });
    if (formal.configured) { configured.value = true; loginEndpoint = '/api/auth/password/login'; }
    else configured.value = (await request('/api/auth/uat-password/config', UatPasswordConfigSchema, { signal: controller.signal })).configured;
  }
  catch (error) { if (active) failure.value = toFailure(error); }
});
onBeforeUnmount(() => { active = false; password.value = ''; controller.abort(); });
async function login() {
  if (busy.value) return;
  busy.value = true; failure.value = null;
  const epoch = session.epoch;
  const body = { username: username.value.trim().toLowerCase(), password: password.value };
  password.value = '';
  try {
    const value = await request(loginEndpoint, SessionResponseSchema, {
      method: 'POST', body, idempotencyKey: crypto.randomUUID(), signal: controller.signal,
    });
    if (active && session.acceptLogin(value, epoch)) await router.replace(accountReturnPath(route.query['returnTo'], session.has));
  } catch (error) {
    if (active) {
      failure.value = toFailure(error);
      if (failure.value.kind === 'unknown') {
        await session.refresh();
        if (active && session.session) await router.replace(accountReturnPath(route.query['returnTo'], session.has));
      }
    }
  } finally { body.password = ''; busy.value = false; }
}
</script>
<template>
  <form v-if="configured" class="password-login" @submit.prevent="login">
    <h2>账号密码登录</h2>
    <label for="uat-username">账号</label>
    <input id="uat-username" v-model="username" name="username" autocomplete="username" maxlength="40" required :disabled="busy">
    <label for="uat-password">密码</label>
    <input id="uat-password" v-model="password" name="password" type="password" autocomplete="current-password" maxlength="128" required :disabled="busy">
    <OutcomeNotice v-if="failure" :failure="failure" />
    <el-button type="primary" native-type="submit" :loading="busy" :disabled="!username.trim() || !password">登录客房系统</el-button>
    <p class="verification-note">忘记密码请联系管理员重置。账号由管理员开通。</p>
  </form>
  <OutcomeNotice v-else-if="failure" :failure="failure" />
</template>
<style scoped>
.password-login { display: flex; flex-direction: column; gap: 10px; margin: 24px 0; }
.password-login h2 { font-size: 18px; margin: 0 0 4px; }
.password-login label { text-align: left; font-size: 14px; }
.password-login input { min-height: 44px; padding: 8px 12px; border: 1px solid var(--temple-line); border-radius: 5px; color: var(--temple-ink); background: white; width: 100%; box-sizing: border-box; }
</style>
