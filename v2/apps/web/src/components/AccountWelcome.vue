<script setup lang="ts">
import { ElDialog, ElInput } from 'element-plus';
import 'element-plus/theme-chalk/el-dialog.css';
import 'element-plus/theme-chalk/el-input.css';
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { AccountOkSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { logoutAccount, recoverAccountSession } from '../account-session';
import { accountReturnPath, routePath } from '../route-access';
import { useSession } from '../stores/session';
import OutcomeNotice from './OutcomeNotice.vue';
const session = useSession(), router = useRouter(), route = useRoute();
const name = ref(''), busy = ref(false), loggingOut = ref(false), failure = ref<RequestFailure | null>(null);
let logoutKey: string | undefined;
async function save() {
  if (busy.value || loggingOut.value || !session.session) return;
  const csrf = session.session.csrfToken;
  const epoch = session.epoch;
  const returnTo = accountReturnPath(routePath(route.path) === '/my' ? route.query['returnTo'] : route.fullPath, session.has);
  busy.value=true; failure.value=null;
  try {
    await request('/api/account/name',AccountOkSchema,{ method:'PUT',body:{ name:name.value },csrfToken:csrf,idempotencyKey:crypto.randomUUID() });
    if (session.session?.csrfToken !== csrf) return;
    await router.replace({ path: '/my', query: { returnTo }, force: true });
  } catch(error) {
    failure.value = await recoverAccountSession(error, session, router, epoch, returnTo);
  } finally { busy.value=false; }
}
async function logout() {
  if (busy.value || loggingOut.value) return;
  loggingOut.value = true;
  failure.value = null;
  logoutKey ??= crypto.randomUUID();
  try {
    await logoutAccount(session, router, logoutKey);
    logoutKey = undefined;
  } catch (error) {
    failure.value = toFailure(error);
    if (failure.value.kind === 'rejected') logoutKey = undefined;
  } finally { loggingOut.value = false; }
}
</script>
<template>
  <el-dialog :model-value="true" title="欢迎师兄" :close-on-click-modal="false" :close-on-press-escape="false" :show-close="false" width="min(440px, 94vw)">
    <form @submit.prevent="save">
      <p>请问如何称呼您？保存后显示为“{{ name.trim() || '扁担' }}师兄”。</p>
      <label for="first-account-name">称呼</label>
      <el-input id="first-account-name" v-model="name" placeholder="例如：扁担" maxlength="40" :disabled="busy || loggingOut" />
      <OutcomeNotice v-if="failure" :failure="failure" />
      <el-button type="primary" native-type="submit" :loading="busy" :disabled="loggingOut || !name.trim()">保存称呼</el-button>
      <el-button native-type="button" :loading="loggingOut" :disabled="busy" @click="logout">退出登录</el-button>
    </form>
  </el-dialog>
</template>
