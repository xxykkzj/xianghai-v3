<script setup lang="ts">
import { ElDialog, ElInput } from 'element-plus';
import 'element-plus/theme-chalk/el-dialog.css';
import 'element-plus/theme-chalk/el-input.css';
import { ref, watch, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { AccountOkSchema, AccountProfileSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import OutcomeNotice from './OutcomeNotice.vue';
const session = useSession(), router = useRouter(), open = ref(false), name = ref(''), busy = ref(false), failure = ref<RequestFailure | null>(null);
let active = true;
onBeforeUnmount(()=>{ active=false; });
watch(()=>session.session?.staff.id,async id=>{
  if (!id) return;
  try {
    const profile = await request('/api/account',AccountProfileSchema);
    if (!active || session.session?.staff.id !== id) return;
    open.value = !profile.profileCompleted;
    if (profile.mustChangePassword && profile.profileCompleted) await router.replace('/my');
  } catch(error) { if(active) failure.value=toFailure(error); }
},{ immediate:true });
async function save() {
  if (busy.value || !session.session) return;
  busy.value=true; failure.value=null;
  try {
    await request('/api/account/name',AccountOkSchema,{ method:'PUT',body:{ name:name.value },csrfToken:session.session.csrfToken,idempotencyKey:crypto.randomUUID() });
    await session.refresh(); open.value=false; await router.replace('/my');
  } catch(error) { failure.value=toFailure(error); } finally { busy.value=false; }
}
</script>
<template>
  <el-dialog v-model="open" title="欢迎师兄" :close-on-click-modal="false" :close-on-press-escape="false" :show-close="false" width="min(440px, 94vw)">
    <form @submit.prevent="save">
      <p>请问如何称呼您？保存后显示为“{{ name.trim() || '扁担' }}师兄”。</p>
      <label for="first-account-name">称呼</label>
      <el-input id="first-account-name" v-model="name" placeholder="例如：扁担" maxlength="40" :disabled="busy" />
      <OutcomeNotice v-if="failure" :failure="failure" />
      <el-button type="primary" native-type="submit" :loading="busy" :disabled="!name.trim()">保存称呼</el-button>
    </form>
  </el-dialog>
</template>
