<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { DraftResponseSchema, ReservationResponseSchema, type Reservation } from '@hms/contracts';
import { request, RequestFailure, toFailure, type RequestFailure as Failure } from '../api';
import { useSession } from '../stores/session';
import { useProtectedOperation } from '../reservations/operation';
import { unregisteredPayload } from '../integrations/safety';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
const id = String(useRoute().params['draftId']),
    router = useRouter(),
    session = useSession();
const draft = shallowRef<ReturnType<typeof DraftResponseSchema.parse>['draft'] | null>(null),
    reservation = shallowRef<Reservation | null>(null);
const from = ref(''),
    to = ref(''),
    loaded = ref(false),
    loading = ref(false),
    failure = shallowRef<Failure | null>(null);
let alive = true,
    sequence = 0;
const dateLocked = computed(() =>
    draft.value?.reservationVersion !== null && draft.value?.reservationId
        ? !reservation.value ||
          reservation.value.stays.some(
              (stay) =>
                  stay.actualCheckInAt !== null ||
                  (stay.occupants ?? []).some((person) => person.actualCheckInAt !== null),
          )
        : false,
);
const dirty = computed(
    () => !draft.value || from.value !== draft.value.payload.during.from || to.value !== draft.value.payload.during.to,
);
const operation = useProtectedOperation(`unregistered:${id}`, async (body) => {
    ++sequence;
    const result = DraftResponseSchema.safeParse(body);
    if (result.success) {
        await apply(result.data.draft);
        operation.success.value = '草稿已保存，可建立按房订单。';
    } else {
        const result = ReservationResponseSchema.parse(body);
        await router.replace(`/reservations/${result.reservation.id}`);
    }
});
async function apply(value: NonNullable<typeof draft.value>) {
    if (
        value.payload.source !== 'FRONT_DESK' ||
        value.payload.mode !== 'ROOM_BLOCK' ||
        value.payload.members.length ||
        value.payload.team !== null
    )
        throw new Error('不是无登记按房草稿');
    if (value.reservationId && value.reservationVersion === null) {
        await router.replace(`/reservations/${value.reservationId}`);
        return;
    }
    draft.value = value;
    from.value = value.payload.during.from;
    to.value = value.payload.during.to;
    if (value.reservationId) {
        const data = await request(`/api/reservations/${value.reservationId}`, ReservationResponseSchema);
        if (alive) reservation.value = data.reservation;
    }
}
async function load() {
    const current = ++sequence;
    loading.value = true;
    failure.value = null;
    reservation.value = null;
    try {
        const data = await request(`/api/reservation-drafts/${id}`, DraftResponseSchema);
        if (alive && current === sequence) {
            await apply(data.draft);
            if (current === sequence) loaded.value = true;
        }
    } catch (error: unknown) {
        if (alive && current === sequence) {
            const problem = toFailure(error);
            if (problem.httpStatus === 404) loaded.value = true;
            else failure.value = problem;
        }
    } finally {
        if (alive && current === sequence) loading.value = false;
    }
}
async function save() {
    if (!loaded.value || dateLocked.value) return;
    try {
        await operation.run(
            `/api/reservation-drafts/${id}`,
            {
                expectedVersion: draft.value?.version ?? 0,
                payload: unregisteredPayload({ from: from.value, to: to.value }),
            },
            DraftResponseSchema,
            'PUT',
        );
    } catch {
        failure.value = new RequestFailure(
            'rejected',
            'VALIDATION_ERROR',
            '请填写有效日期，计划离开必须晚于计划到达。',
        );
    }
}
async function submit() {
    const value = draft.value;
    if (!value || dirty.value) return;
    await operation.run(
        value.reservationId ? `/api/reservations/${value.reservationId}` : '/api/reservations',
        {
            draftId: id,
            draftVersion: value.version,
            ...(value.reservationId ? { expectedVersion: value.reservationVersion } : {}),
        },
        ReservationResponseSchema,
        value.reservationId ? 'PUT' : 'POST',
    );
}
onMounted(load);
onBeforeUnmount(() => {
    alive = false;
    ++sequence;
    draft.value = null;
    reservation.value = null;
});
</script>
<template>
    <section>
        <PageHeader title="无登记按房预订" description="只登记用房日期和整房用途，实际人数保持未登记。" help="这里只登记用房日期。房间按整房预留，每间房明确男众或女众用途；实际人数显示“未登记”，不会生成虚构访客。"><template #actions><RouterLink to="/reservations">返回预订列表</RouterLink></template></PageHeader>

        <ProtectedOperationNotice :operation="operation" /><OutcomeNotice v-if="failure" :failure="failure" />
        <section class="inventory-panel">
            <p v-if="dateLocked" class="verification-note">
                此订单已有实际入住历史或历史尚未成功读取，整单日期不可修改。请在订单中按房续住或换房。
            </p>
            <fieldset
                :disabled="
                    operation.blocked.value || loading || !loaded || dateLocked || !session.has('reservations.manage')
                "
                class="reservation-fields"
            >
                <label>计划到达<input v-model="from" type="date" /></label
                ><label>计划离开<input v-model="to" type="date" /></label>
            </fieldset>
            <p>不填写姓名、电话、证件或团队信息。</p>
            <div class="form-actions">
                <el-button :disabled="operation.blocked.value || !loaded || dateLocked || !from || !to" @click="save"
                    >保存按房草稿</el-button
                ><el-button
                    type="primary"
                    :disabled="operation.blocked.value || !draft || dirty || dateLocked"
                    @click="submit"
                    >{{ draft?.reservationId ? '保存订单日期' : '建立按房订单' }}</el-button
                ><el-button :disabled="operation.busy.value" @click="load">重新读取草稿</el-button>
            </div>
        </section>
    </section>
</template>
