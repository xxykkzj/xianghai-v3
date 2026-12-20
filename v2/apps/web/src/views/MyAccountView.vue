<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { ElInput } from 'element-plus';
import 'element-plus/theme-chalk/el-input.css';
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import { AccountOkSchema, AccountProfileSchema, AccountSessionsSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { capabilityLabels, roleLabels } from '../labels';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const store=useSession(), router=useRouter(), profile=ref<ReturnType<typeof AccountProfileSchema.parse>|null>(null);
const sessions=ref<ReturnType<typeof AccountSessionsSchema.parse>['sessions']>([]), name=ref(''), currentPassword=ref(''), newPassword=ref(''), busy=ref(false), saved=ref(''), failure=ref<RequestFailure|null>(null);
onBeforeUnmount(()=>{ currentPassword.value=''; newPassword.value=''; });
async function load() {
  try { profile.value=await request('/api/account',AccountProfileSchema); name.value=profile.value.name.replace(/师兄$/u,''); sessions.value=(await request('/api/account/sessions',AccountSessionsSchema)).sessions; }
  catch(error){ failure.value=toFailure(error); }
}
async function write(path:string,body:unknown,method:'POST'|'PUT'='PUT',endsSession=false) {
  if(busy.value||!store.session)return;
  busy.value=true; failure.value=null; saved.value='';
  try{
    await request(path,AccountOkSchema,{method,body,csrfToken:store.session.csrfToken,idempotencyKey:crypto.randomUUID()});
    if(endsSession){store.clear();await router.replace('/login');}
    else{saved.value='已保存。';await store.refresh();await load();}
  }catch(error){failure.value=toFailure(error);if(endsSession&&failure.value.kind==='unknown'){await store.refresh();if(!store.session)await router.replace('/login');}}
  finally{busy.value=false;}
}
async function password(){const body={currentPassword:currentPassword.value,newPassword:newPassword.value};currentPassword.value='';newPassword.value='';try{await write('/api/account/password',body,'PUT',true);}finally{body.currentPassword='';body.newPassword='';}}
onMounted(load);
</script>
<template>
  <section><PageHeader title="我的" />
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
    <OutcomeNotice v-if="failure" :failure="failure" /><p v-if="saved" role="status">{{ saved }}</p>
    <template v-if="profile">
      <p>{{ profile.name }} · 账号：{{ profile.username || '尚未开通密码账号' }}</p>
      <p v-if="profile.mustChangePassword" role="alert">请修改管理员提供的初始密码，再继续使用客房功能。</p>
      <form v-if="profile.hasPassword" class="account-form" @submit.prevent="write('/api/account/name',{name})"><h2>显示称呼</h2><label for="my-name">称呼（自动加“师兄”）</label><el-input id="my-name" v-model="name" maxlength="40" /><el-button native-type="submit" :loading="busy">保存称呼</el-button></form>
      <form v-if="profile.hasPassword" class="account-form" @submit.prevent="password"><h2>修改密码</h2><label for="my-current-password">当前密码</label><el-input id="my-current-password" v-model="currentPassword" type="password" autocomplete="current-password" maxlength="128" /><label for="my-new-password">新密码（12–128个字符）</label><el-input id="my-new-password" v-model="newPassword" type="password" autocomplete="new-password" maxlength="128" /><p>修改后所有设备退出，请用新密码重新登录。</p><el-button native-type="submit" :loading="busy" :disabled="!currentPassword||newPassword.length<12">修改密码并退出</el-button></form>
      <div class="account-form"><h2>登录设备</h2><p>每个设备独立登录，有效期八小时。顶部“退出登录”只退出当前设备。</p><ul><li v-for="s in sessions" :key="s.id">{{ s.current?'当前设备':s.audience==='WEB'?'网页设备':'微信保洁小程序' }} · {{ new Date(s.createdAt).toLocaleString() }} 登录</li></ul><el-button :loading="busy" @click="write('/api/account/logout-all',{},'POST',true)">退出全部设备</el-button></div>
    </template>
  </section>
</template>
<style scoped>.account-form{display:flex;flex-direction:column;gap:var(--space-3);max-width:520px;margin:var(--space-5) 0;padding:var(--space-4);background:var(--temple-surface);border:1px solid var(--temple-line);border-radius:var(--radius);overflow-wrap:anywhere}.account-form h2{margin:0;font-size:18px}.account-details dd{min-width:0}.role-tags{flex-wrap:wrap}</style>
