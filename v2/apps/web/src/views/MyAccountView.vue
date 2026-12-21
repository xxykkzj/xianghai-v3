<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { ElInput } from 'element-plus';
import 'element-plus/theme-chalk/el-input.css';
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { AccountOkSchema, AccountProfileSchema, AccountSessionsSchema, SessionResponseSchema } from '@hms/contracts';
import { request, type RequestFailure } from '../api';
import { endAccountSession, recoverAccountSession } from '../account-session';
import { accountReturnPath } from '../route-access';
import { useSession } from '../stores/session';
import { capabilityLabels, roleLabels } from '../labels';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const store=useSession(), router=useRouter(), route=useRoute(), profile=ref<ReturnType<typeof AccountProfileSchema.parse>|null>(null);
const sessions=ref<ReturnType<typeof AccountSessionsSchema.parse>['sessions']>([]), name=ref(''), currentPassword=ref(''), newPassword=ref(''), busy=ref(false), saved=ref(''), failure=ref<RequestFailure|null>(null);
const initialPassword = computed(() => profile.value?.mustChangePassword ?? store.session?.accountSetup?.mustChangePassword ?? false);
const returnPath = () => accountReturnPath(route.query['returnTo'], store.has);
onBeforeUnmount(()=>{ currentPassword.value=''; newPassword.value=''; });
async function load() {
  const epoch = store.epoch;
  const returnTo = returnPath();
  try { profile.value=await request('/api/account',AccountProfileSchema); name.value=profile.value.name.replace(/师兄$/u,''); sessions.value=(await request('/api/account/sessions',AccountSessionsSchema)).sessions; }
  catch(error){ failure.value = await recoverAccountSession(error, store, router, epoch, returnTo); }
}
async function signOut(returnTo = '/') {
  await endAccountSession(store, router, returnTo);
}
async function write(path:string,body:unknown,method:'POST'|'PUT'='PUT',finish?: () => Promise<void>) {
  if(busy.value||!store.session)return;
  const epoch = store.epoch;
  const returnTo = returnPath();
  busy.value=true; failure.value=null; saved.value='';
  try{
    await request(path,AccountOkSchema,{method,body,csrfToken:store.session.csrfToken,idempotencyKey:crypto.randomUUID()});
    if(finish){await finish();}
    else{saved.value='已保存。';await store.refresh();await load();}
  }catch(error){
    failure.value = await recoverAccountSession(error, store, router, epoch, returnTo);
    if (finish && failure.value?.kind === 'unknown' && store.epoch === epoch) await store.refresh();
  }
  finally{busy.value=false;}
}
async function password() {
  if (busy.value || !profile.value) return;
  const body = { currentPassword: currentPassword.value, newPassword: newPassword.value };
  const { mustChangePassword, username } = profile.value;
  const returnTo = returnPath();
  const epoch = store.epoch;
  currentPassword.value = '';
  newPassword.value = '';
  try {
    await write('/api/account/password', body, 'PUT', async () => {
      if (!mustChangePassword || !username) { await signOut(); return; }
      // The password change revokes every old session, including this device's session.
      try {
        const value = await request('/api/auth/password/login', SessionResponseSchema, {
          method: 'POST', body: { username, password: body.newPassword }, idempotencyKey: crypto.randomUUID(),
        });
        if (!store.acceptLogin(value, epoch)) return;
      } catch {
        if (store.epoch === epoch) await signOut(returnTo);
        return;
      }
      await router.replace(accountReturnPath(returnTo, store.has));
    });
  } finally {
    body.currentPassword = '';
    body.newPassword = '';
  }
}
onMounted(load);
</script>
<template>
  <section><PageHeader v-if="!initialPassword" title="我的" />
    <OutcomeNotice v-if="failure" :failure="failure" /><p v-if="saved" role="status">{{ saved }}</p>
    <form v-if="initialPassword || profile?.hasPassword" class="account-form" @submit.prevent="password">
      <h1 v-if="initialPassword">修改密码</h1><h2 v-else>修改密码</h2>
      <label for="my-current-password">当前密码</label><el-input id="my-current-password" v-model="currentPassword" type="password" autocomplete="current-password" maxlength="128" />
      <label for="my-new-password">新密码（12–128个字符）</label><el-input id="my-new-password" v-model="newPassword" type="password" autocomplete="new-password" maxlength="128" />
      <p>{{ initialPassword ? '修改后，其他设备需用新密码重新登录。' : '修改后所有设备退出，请用新密码重新登录。' }}</p>
      <el-button native-type="submit" :loading="busy" :disabled="!profile || !currentPassword || newPassword.length < 12">{{ initialPassword ? '修改密码' : '修改密码并退出' }}</el-button>
    </form>
    <section v-if="store.session" class="account-form" data-testid="my-permissions" aria-labelledby="my-permissions-heading">
      <h2 id="my-permissions-heading">当前岗位与权限</h2>
      <dl class="account-details"><dt>姓名</dt><dd>{{ store.session.staff.name }}</dd><dt>员工编号</dt><dd class="identifier">{{ store.session.staff.id }}</dd></dl>
      <div v-if="store.roles.length" class="role-tags" aria-label="当前岗位"><el-tag v-for="role in store.roles" :key="role" effect="plain">{{ roleLabels[role] }}</el-tag></div>
      <p v-else>岗位待确认。请联系住宿管理员核对身份并分配岗位。</p>
      <details class="capability-panel" aria-labelledby="capability-heading"><summary>查看当前岗位权限</summary>
        <h3 id="capability-heading">当前可用权限</h3><p class="muted">以下权限由服务器确认，岗位调整后会即时重新核验。</p>
        <ul><li v-for="capability in store.session.capabilities" :key="capability">{{ capabilityLabels[capability] ?? capability }}</li></ul>
        <RouterLink v-if="store.has('staff.read')" class="text-link" to="/staff">前往员工与岗位 →</RouterLink>
      </details>
      <el-button @click="store.refresh">刷新岗位</el-button>
      <OutcomeNotice v-if="store.problem" :failure="store.problem" />
    </section>
    <template v-if="profile">
      <p>{{ profile.name }} · 账号：{{ profile.username || '尚未开通密码账号' }}</p>
      <form v-if="profile.hasPassword" class="account-form" @submit.prevent="write('/api/account/name',{name})"><h2>显示称呼</h2><label for="my-name">称呼（自动加“师兄”）</label><el-input id="my-name" v-model="name" maxlength="40" /><el-button native-type="submit" :loading="busy">保存称呼</el-button></form>
      <div class="account-form"><h2>登录设备</h2><p>每个设备独立登录，有效期八小时。顶部“退出登录”只退出当前设备。</p><ul><li v-for="s in sessions" :key="s.id">{{ s.current?'当前设备':s.audience==='WEB'?'网页设备':'微信保洁小程序' }} · {{ new Date(s.createdAt).toLocaleString() }} 登录</li></ul><el-button :loading="busy" @click="write('/api/account/logout-all',{},'POST',signOut)">退出全部设备</el-button></div>
    </template>
  </section>
</template>
<style scoped>.account-form{display:flex;flex-direction:column;gap:var(--space-3);max-width:520px;margin:var(--space-5) 0;padding:var(--space-4);background:var(--temple-surface);border:1px solid var(--temple-line);border-radius:var(--radius);overflow-wrap:anywhere}.account-form h1,.account-form h2{margin:0;font-size:18px}.account-details dd{min-width:0}.role-tags{flex-wrap:wrap}</style>
