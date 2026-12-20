<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { SessionResponseSchema } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import OutcomeNotice from '../components/OutcomeNotice.vue';

interface Identity { id: string; name: string }
const identities = ref<Identity[]>([]);
const staffId = ref('');
const busy = ref(false);
let loginKey: string | null = null;
const failure = ref<RequestFailure | null>(null);
const router = useRouter();
const session = useSession();
const identitiesSchema = {
  parse(value: unknown): { identities: Identity[] } {
    if (typeof value !== 'object' || value === null || !('identities' in value) || !Array.isArray(value.identities)) throw new Error('开发身份列表格式无效');
    const parsed: Identity[] = value.identities.map((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null || !('id' in entry) || !('name' in entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') throw new Error('开发身份格式无效');
      return { id: entry.id, name: entry.name };
    });
    return { identities: parsed };
  },
};

async function load() {
  failure.value = null;
  try {
    identities.value = (await request('/api/dev/identities', identitiesSchema)).identities;
    staffId.value = identities.value[0]?.id ?? '';
  } catch (error: unknown) {
    failure.value = toFailure(error);
  }
}
async function login() {
  busy.value = true;
  failure.value = null;
  loginKey ??= crypto.randomUUID();
  try {
    await request('/api/dev/login', SessionResponseSchema, { method: 'POST', body: { staffId: staffId.value }, idempotencyKey: loginKey });
    loginKey = null;
    await session.refresh();
    if (session.session) await router.replace('/');
    else failure.value = session.problem;
  } catch (error: unknown) {
    failure.value = toFailure(error);
    if (failure.value.kind === 'rejected') loginKey = null;
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>

<template>
  <form class="development-login" @submit.prevent="login">
    <p class="development-note">仅供本机开发 · 全部为合成身份</p>
    <OutcomeNotice v-if="failure" :failure="failure" />
    <label for="synthetic-identity">合成身份</label>
    <select id="synthetic-identity" v-model="staffId" :disabled="busy || failure?.kind === 'unknown'">
      <option v-for="identity in identities" :key="identity.id" :value="identity.id">{{ identity.name }}</option>
    </select>
    <el-button native-type="submit" type="primary" :loading="busy" :disabled="!staffId">{{ failure?.kind === 'unknown' ? '用原登录请求核对' : '使用合成身份进入' }}</el-button>
    <el-button v-if="identities.length === 0" @click="load">重新读取身份</el-button>
  </form>
</template>

<style>
.development-login { display: flex; flex-direction: column; gap: 12px; margin-top: 30px; }
.development-login select { min-height: 44px; padding: 8px 12px; border: 1px solid var(--temple-line); border-radius: 5px; color: var(--temple-ink); background: white; width: 100%; }
.development-login .el-button + .el-button { margin-left: 0; }
.development-note { font-size: 12px; color: var(--temple-gold); }
</style>
