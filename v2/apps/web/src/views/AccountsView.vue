<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { ElInput, ElCheckbox, ElCheckboxGroup, ElSwitch } from 'element-plus';
import 'element-plus/theme-chalk/el-input.css';
import 'element-plus/theme-chalk/el-checkbox.css';
import 'element-plus/theme-chalk/el-checkbox-group.css';
import 'element-plus/theme-chalk/el-switch.css';
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { AccountListSchema, AccountOkSchema, StaffAccessResponseSchema, ROLES, type Role } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const store=useSession(), accounts=ref<ReturnType<typeof AccountListSchema.parse>['accounts']>([]), username=ref(''), name=ref(''), password=ref(''), roles=ref<Role[]>([]), busy=ref(false), failure=ref<RequestFailure|null>(null), saved=ref(false);
const editNames=ref<Record<string,string>>({}), resets=ref<Record<string,string>>({});
const labels:Record<Role,string>={ADMIN:'管理员',FRONT_DESK:'前台',HOUSEKEEPING:'保洁'};
onBeforeUnmount(()=>{password.value='';resets.value={};});
async function load(){try{accounts.value=(await request('/api/accounts',AccountListSchema)).accounts;for(const a of accounts.value)editNames.value[a.staffId]=a.name.replace(/师兄$/u,'');}catch(error){failure.value=toFailure(error);}}
async function write(path:string,body:unknown,method:'POST'|'PUT',access=false){
  if(busy.value||!store.session)return;
  busy.value=true;failure.value=null;saved.value=false;
  try{const options={method,body,csrfToken:store.session.csrfToken,idempotencyKey:crypto.randomUUID()};
    if(access) await request(path,StaffAccessResponseSchema,options); else await request(path,AccountOkSchema,options);saved.value=true;await store.refresh();if(store.has('staff.read'))await load();else accounts.value=[];}
  catch(error){failure.value=toFailure(error);if(failure.value.kind==='unknown')await load();}
  finally{busy.value=false;}
}
async function create(){const body={username:username.value,password:password.value,name:name.value,roles:roles.value};password.value='';try{await write('/api/accounts',body,'POST');}finally{body.password='';}}
async function reset(id:string){const body={password:resets.value[id]??''};resets.value[id]='';try{await write(`/api/accounts/${id}/password`,body,'PUT');}finally{body.password='';}}
onMounted(load);
</script>
<template>
  <section><PageHeader title="账号管理" description="由管理员开通账号，员工首次登录设置称呼并修改初始密码。账号新增立即生效。">
            <template #actions><el-button @click="load">刷新</el-button></template>
        </PageHeader>
    <OutcomeNotice v-if="failure" :failure="failure" /><p v-if="saved" role="status">已保存，请核对列表。</p>
    <form v-if="store.has('staff.manage')" class="account-card" @submit.prevent="create"><h2>开通账号</h2><label for="new-username">账号名（3–40个字母、数字或 . _ -）</label><el-input id="new-username" v-model="username" maxlength="40" autocomplete="off" /><label for="new-account-name">员工称呼</label><el-input id="new-account-name" v-model="name" maxlength="40" placeholder="例如：扁担" /><label for="new-account-password">初始密码（12–128个字符）</label><el-input id="new-account-password" v-model="password" type="password" autocomplete="new-password" maxlength="128" /><el-checkbox-group v-model="roles"><el-checkbox v-for="role in ROLES" :key="role" :value="role">{{ labels[role] }}</el-checkbox></el-checkbox-group><el-button native-type="submit" type="primary" :loading="busy" :disabled="!username||!name||password.length<12">开通账号</el-button></form>
    <div class="staff-grid"><article v-for="a in accounts" :key="a.staffId" class="account-card"><h2>{{ a.name }}</h2><p>{{ a.username }} · {{ a.enabled?'启用':'停用' }}{{ a.mustChangePassword?' · 待修改初始密码':'' }}</p>
      <template v-if="store.has('staff.manage')"><label :for="`name-${a.staffId}`">显示称呼</label><el-input :id="`name-${a.staffId}`" v-model="editNames[a.staffId]" maxlength="40" /><el-button :loading="busy" @click="write(`/api/accounts/${a.staffId}/name`,{name:editNames[a.staffId]},'PUT')">保存称呼</el-button><el-checkbox-group v-model="a.roles"><el-checkbox v-for="role in ROLES" :key="role" :value="role">{{ labels[role] }}</el-checkbox></el-checkbox-group><el-switch v-model="a.enabled" active-text="账号启用" aria-label="账号启用" /><el-button :loading="busy" @click="write(`/api/staff/${a.staffId}/access`,{roles:a.roles,enabled:a.enabled},'PUT',true)">保存岗位与状态</el-button><p>停用立即撤销全部设备会话；再次启用后需要重新登录。</p><label :for="`reset-${a.staffId}`">重置密码</label><el-input :id="`reset-${a.staffId}`" v-model="resets[a.staffId]" type="password" autocomplete="new-password" maxlength="128" /><el-button :loading="busy" :disabled="(resets[a.staffId]?.length??0)<12" @click="reset(a.staffId)">重置并退出所有设备</el-button></template>
    </article></div>
  </section>
</template>
<style scoped>.account-card{display:flex;flex-direction:column;gap:12px;padding:20px;margin:20px 0;background:white;border:1px solid var(--temple-line);border-radius:8px;max-width:560px}.account-card h2{margin:0;font-size:18px}</style>
