<script setup lang="ts">
import { ElDialog, ElInput } from 'element-plus';
import 'element-plus/theme-chalk/el-dialog.css';
import 'element-plus/theme-chalk/el-input.css';
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { AccountOkSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { accountReturnPath } from '../route-access';
import { useSession } from '../stores/session';
import OutcomeNotice from './OutcomeNotice.vue';
const session = useSession(), router = useRouter(), route = useRoute();
const name = ref(''), busy = ref(false), failure = ref<RequestFailure | null>(null);
async function save() {
  if (busy.value || !session.session) return;
  const csrf = session.session.csrfToken;
  busy.value=true; failure.value=null;
  try {
    await request('/api/account/name',AccountOkSchema,{ method:'PUT',body:{ name:name.value },csrfToken:csrf,idempotencyKey:crypto.randomUUID() });
    if (session.session?.csrfToken !== csrf) return;
    const returnTo = accountReturnPath(route.path === '/my' ? route.query['returnTo'] : route.fullPath, session.has);
    await router.replace({ path: '/my', query: { returnTo }, force: true });
  } catch(error) { failure.value=toFailure(error); } finally { busy.value=false; }
}
</script>
<template>
  <el-dialog :model-value="true" title="欢迎师兄" :close-on-click-modal="false" :close-on-press-escape="false" :show-close="false" width="min(440px, 94vw)">
    <form @submit.prevent="save">
      <p>请问如何称呼您？保存后显示为“{{ name.trim() || '扁担' }}师兄”。</p>
      <label for="first-account-name">称呼</label>
      <el-input id="first-account-name" v-model="name" placeholder="例如：扁担" maxlength="40" :disabled="busy" />
      <OutcomeNotice v-if="failure" :failure="failure" />
      <el-button type="primary" native-type="submit" :loading="busy" :disabled="!name.trim()">保存称呼</el-button>
    </form>
  </el-dialog>
</template>
