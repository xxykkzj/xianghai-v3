<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { request, toFailure, type RequestFailure } from '../../api';
import { canVisit } from '../../route-access';
import { useSession } from '../../stores/session';
import OutcomeNotice from '../OutcomeNotice.vue';

const session = useSession();
const router = useRouter();
const menu = ref<HTMLElement | null>(null);
const expanded = ref(false);
const loggingOut = ref(false);
const logoutFailure = ref<RequestFailure | null>(null);
let logoutKey: string | null = null;
const myAccountAvailable = computed(() => router.getRoutes().some(route => route.path === '/my') && canVisit('/my', session.has));
const logoutSchema = {
  parse(value: unknown): { ok: true } {
    if (typeof value !== 'object' || value === null || !('ok' in value) || value.ok !== true) throw new Error('退出结果不完整');
    return { ok: true };
  },
};
async function logout() {
  const csrfToken = session.session?.csrfToken;
  if (!csrfToken) { await session.refresh(); return; }
  expanded.value = false;
  loggingOut.value = true;
  logoutFailure.value = null;
  logoutKey ??= crypto.randomUUID();
  try {
    await request('/api/logout', logoutSchema, { method: 'POST', body: {}, csrfToken, idempotencyKey: logoutKey });
    await finishLogout();
  } catch (error: unknown) {
    const failure = toFailure(error);
    if (failure.httpStatus === 401) await finishLogout();
    else {
      logoutFailure.value = failure;
      if (failure.kind === 'rejected') logoutKey = null;
    }
  } finally {
    loggingOut.value = false;
  }
}
async function finishLogout() {
  session.clear();
  logoutKey = null;
  logoutFailure.value = null;
  await router.replace('/login');
}
async function toggle() {
  expanded.value = !expanded.value;
  if (expanded.value) {
    await nextTick();
    menu.value?.querySelector<HTMLElement>('.account-menu-panel a, .account-menu-panel button')?.focus();
  }
}
function closeAndFocus() {
  expanded.value = false;
  menu.value?.querySelector<HTMLElement>('.account-menu-trigger')?.focus();
}
function closeOutside(event: PointerEvent) {
  if (event.target instanceof Node && !menu.value?.contains(event.target)) expanded.value = false;
}
function closeOnBlur(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !menu.value?.contains(event.relatedTarget)) expanded.value = false;
}
watch(() => router.currentRoute.value.path, () => { expanded.value = false; });
onMounted(() => document.addEventListener('pointerdown', closeOutside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOutside));
</script>

<template>
  <div ref="menu" class="account-menu" @keydown.esc.prevent="closeAndFocus" @focusout="closeOnBlur">
    <el-button class="account-menu-trigger" :aria-label="`账号菜单：${session.session?.staff.name}`" aria-controls="account-actions" :aria-expanded="expanded" :loading="loggingOut" @click="toggle">
      <span class="account-name">{{ session.session?.staff.name }}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </el-button>
    <div v-if="expanded" id="account-actions" class="account-menu-panel" role="group" aria-label="账号操作">
      <RouterLink v-if="myAccountAvailable" to="/my">我的账号</RouterLink>
      <el-button :loading="loggingOut" @click="logout">退出登录</el-button>
    </div>
    <Teleport to="#account-outcome" defer>
      <OutcomeNotice v-if="logoutFailure" :failure="logoutFailure" :can-reconcile="logoutFailure.kind === 'unknown' && !loggingOut" @reconcile="logout" />
    </Teleport>
  </div>
</template>

<style scoped>
.account-menu { position: relative; min-width: 0; }
.account-menu-trigger { max-width: 200px; gap: 8px; }
.account-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
svg { flex-shrink: 0; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; }
.account-menu-panel { position: absolute; top: calc(100% + 8px); right: 0; z-index: 20; min-width: 148px; padding: 8px; background: var(--temple-surface); border: 1px solid var(--temple-line); border-radius: 6px; box-shadow: 0 1px 2px rgba(36, 51, 47, .06); display: flex; flex-direction: column; gap: 8px; }
.account-menu-panel a { padding: 4px 8px; text-decoration: none; }
@media (max-width: 767px) { .account-menu-trigger { max-width: 130px; padding-inline: 8px; } }
</style>
