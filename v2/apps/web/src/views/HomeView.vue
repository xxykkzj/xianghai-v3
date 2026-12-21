<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import { toFailure, type RequestFailure } from '../api';
import { useSession } from '../stores/session';
import { roleLabels } from '../labels';
import { canVisit } from '../route-access';
import { beijingToday } from '../reports/presentation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import FrontdeskWorklist from '../components/stays/FrontdeskWorklist.vue';
import TodaySummary from '../components/home/TodaySummary.vue';
import AdminNeedsAttention from '../components/home/AdminNeedsAttention.vue';
import HousekeepingHome from '../components/HousekeepingHome.vue';
import CardLedger from '../components/home/CardLedger.vue';
import StayHistorySearch from '../components/people/StayHistorySearch.vue';
import { canReadStayHistory } from '../history/query';
const store = useSession();
const router = useRouter();
const pending = computed(() => store.roles.length === 0);
const frontdesk = computed(() => store.roles.includes('ADMIN') || store.roles.includes('FRONT_DESK'));
const roleText = computed(() => store.roles.map(role => roleLabels[role]).join('、'));
const businessDate = ref(beijingToday());
const historyRevision = ref(0);
const historySearch = ref<InstanceType<typeof StayHistorySearch> | null>(null);
const businessDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', weekday: 'long',
});
const businessDateLabel = computed(() => businessDateFormatter.format(new Date(`${businessDate.value}T12:00:00+08:00`)));
const creationFailure = shallowRef<RequestFailure | null>(null);
async function createDraft(team = false) {
  if (!store.has('reservations.manage')) return;
  creationFailure.value = null;
  try {
    const id = crypto.randomUUID();
    localStorage.setItem(`hms:reservation-draft:${store.session?.staff.id}`, id);
    await router.push(`/reservations/drafts/${id}${team ? '?team=1' : ''}`);
  } catch (error: unknown) { creationFailure.value = toFailure(error); }
}
async function createUnregistered() {
  if (!store.has('reservations.manage')) return;
  creationFailure.value = null;
  try { await router.push(`/reservations/unregistered/drafts/${crypto.randomUUID()}`); }
  catch (error: unknown) { creationFailure.value = toFailure(error); }
}
</script>

<template>
  <OutcomeNotice v-if="store.problem" :failure="store.problem" />
  <div v-if="store.session" class="today-home">
    <section v-if="pending" class="pending-home inventory-panel">
      <h1>岗位待确认</h1>
      <p class="lead">您已登录。请联系住宿管理员核对身份并分配岗位。</p>
      <dl class="account-details">
        <dt>姓名</dt><dd>{{ store.session.staff.name }}</dd>
        <dt>员工编号</dt><dd class="identifier">{{ store.session.staff.id }}</dd>
      </dl>
      <p class="muted">岗位确认后，点击“刷新岗位”即可重新查看。</p>
      <el-button @click="store.refresh">刷新岗位</el-button>
    </section>
    <template v-else>
      <header class="home-greeting" data-testid="home-greeting">
        <div class="greeting-line">
          <h1>{{ store.session.staff.name }}，您好</h1>
          <span class="muted" data-testid="home-business-date" :data-business-date="businessDate">· {{ businessDateLabel }} · {{ roleText }}</span>
        </div>
      </header>
      <template v-if="frontdesk">
        <CardLedger v-if="store.has('reservations.read')" :key="`ledger:${store.epoch}`" @history-changed="historyRevision++"
          @search-history="historySearch?.openFromLedger($event)" />
        <StayHistorySearch v-if="frontdesk && canReadStayHistory(store.has)" :key="`history:${store.epoch}`" ref="historySearch"
          :refresh-revision="historyRevision" />
        <section v-if="canVisit('/reports', store.has)" data-testid="home-today-statistics" aria-labelledby="home-today-heading">
          <h2 id="home-today-heading">今日统计</h2>
          <TodaySummary :key="`today:${store.epoch}`" @business-date="businessDate = $event" />
        </section>
        <FrontdeskWorklist v-if="canVisit('/reservations', store.has)" :key="`worklist:${store.epoch}`" />
        <AdminNeedsAttention v-if="store.roles.includes('ADMIN')" :key="`attention:${store.epoch}`" />
        <div v-if="store.has('reservations.manage')" class="form-actions">
          <el-button @click="createDraft()">新建预订</el-button>
          <el-button @click="createDraft(true)">新建团队</el-button>
          <el-button @click="createUnregistered">无登记按房预订</el-button>
        </div>
        <OutcomeNotice v-if="creationFailure" :failure="creationFailure" />
      </template>
      <HousekeepingHome v-else-if="store.roles.includes('HOUSEKEEPING') && canVisit('/tasks', store.has)" :key="`housekeeping:${store.epoch}`" />
    </template>
  </div>
</template>

<style scoped>
.today-home { display: grid; gap: 16px; min-width: 0; }
.home-greeting { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
.greeting-line { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; min-width: 0; }
.greeting-line h1 { overflow-wrap: anywhere; }
.pending-home { width: 100%; max-width: 480px; margin: 32px auto; }
@media (max-width: 767px) {
  .greeting-line { gap: 4px; }
}
</style>
