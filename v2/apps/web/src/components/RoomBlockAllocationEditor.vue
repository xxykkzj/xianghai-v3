<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
    AllocationPlanSchema,
    AllocationPreviewResponseSchema,
    BuildingsResponseSchema,
    FloorsResponseSchema,
    FloorRoomsResponseSchema,
    type Reservation,
    type RoomSummary,
    type AllocationPlacement,
} from '@hms/contracts';
import { request, RequestFailure, toFailure, type RequestFailure as Failure } from '../api';
import { useSession } from '../stores/session';
import OutcomeNotice from './OutcomeNotice.vue';
import AllocationIssues from './AllocationIssues.vue';
const props = defineProps<{ reservation: Reservation; disabled: boolean }>(),
    emit = defineEmits<{ confirm: [ReturnType<typeof AllocationPlanSchema.parse>] }>(),
    session = useSession();
type Row = { id: string; stayId?: string; roomId: string; gender: 'MALE' | 'FEMALE' | ''; from: string; to: string };
const rows = ref<Row[]>(
    props.reservation.stays
        .filter((stay) => stay.status === 'RESERVED')
        .map((stay) => ({
            id: stay.id,
            stayId: stay.id,
            roomId: stay.roomId,
            gender: stay.gender,
            from: stay.during.from,
            to: stay.during.to,
        })),
);
const rooms = ref<(RoomSummary & { label: string })[]>([]),
    loading = ref(false),
    failure = shallowRef<Failure | null>(null),
    preview = shallowRef<ReturnType<typeof AllocationPreviewResponseSchema.parse> | null>(null);
let alive = true,
    revision = 0;
const blocked = computed(() => props.disabled || loading.value);
watch(
    rows,
    () => {
        ++revision;
        preview.value = null;
    },
    { deep: true, flush: 'sync' },
);
async function load() {
    loading.value = true;
    failure.value = null;
    try {
        const result: (RoomSummary & { label: string })[] = [];
        const buildings = (await request('/api/buildings', BuildingsResponseSchema)).buildings;
        for (const building of buildings.filter((item) => !item.archived)) {
            const floors = (await request(`/api/buildings/${building.id}/floors`, FloorsResponseSchema)).floors;
            for (const floor of floors.filter((item) => !item.archived)) {
                const data = await request(
                    `/api/floors/${floor.id}/rooms?date=${props.reservation.during.from}`,
                    FloorRoomsResponseSchema,
                );
                result.push(
                    ...data.rooms
                        .filter((room) => !room.archived && room.kind === 'GUEST')
                        .map((room) => ({
                            ...room,
                            label: `${building.name} · ${floor.name} · ${room.number}（${room.bedCount} 床）`,
                        })),
                );
            }
        }
        if (alive) rooms.value = result;
    } catch (error: unknown) {
        if (alive) failure.value = toFailure(error);
    } finally {
        if (alive) loading.value = false;
    }
}
function plan() {
    const placements: AllocationPlacement[] = rows.value.map((row) => {
        const room = rooms.value.find((item) => item.id === row.roomId);
        if (!room || !row.gender) throw new Error('Room or gender missing');
        return {
            clientId: row.id,
            ...(row.stayId ? { stayId: row.stayId } : {}),
            roomId: room.id,
            roomVersion: room.version,
            during: { from: row.from, to: row.to },
            mode: 'ROOM_BLOCK',
            allocationMode: 'EXCLUSIVE',
            gender: row.gender,
        };
    });
    return AllocationPlanSchema.parse({ expectedVersion: props.reservation.version, placements });
}
async function check() {
    failure.value = null;
    preview.value = null;
    const current = revision;
    try {
        const body = plan();
        loading.value = true;
        const result = await request(
            `/api/reservations/${props.reservation.id}/allocation/preview`,
            AllocationPreviewResponseSchema,
            {
                method: 'POST',
                body,
                ...(session.session ? { csrfToken: session.session.csrfToken } : {}),
                idempotencyKey: crypto.randomUUID(),
            },
        );
        if (alive && current === revision) preview.value = result;
    } catch (error: unknown) {
        if (alive)
            failure.value =
                error instanceof RequestFailure
                    ? error
                    : new RequestFailure('rejected', 'VALIDATION_ERROR', '请逐房选择有效房间、男女用途和住宿日期。');
    } finally {
        if (alive) loading.value = false;
    }
}
function add() {
    rows.value.push({
        id: crypto.randomUUID(),
        roomId: '',
        gender: '',
        from: props.reservation.during.from,
        to: props.reservation.during.to,
    });
}
function confirm() {
    if (preview.value?.allowed && !blocked.value) emit('confirm', plan());
}
onMounted(load);
onBeforeUnmount(() => {
    alive = false;
});
</script>
<template>
    <section class="inventory-panel">
        <h2>按房分配</h2>
        <p>
            以下为本订单全部待入住房间的目标安排。已入住房间保留；有未收回或遗失房卡时须先处理原卡。男众与女众不能混住。
        </p>
        <OutcomeNotice v-if="failure" :failure="failure" />
        <fieldset :disabled="blocked">
            <div v-for="(row, index) in rows" :key="row.id" class="inventory-panel" data-testid="unregistered-room">
                <div class="reservation-fields">
                    <label
                        >第 {{ index + 1 }} 间房<select :aria-label="`第 ${index + 1} 间房`" v-model="row.roomId">
                            <option value="">请选择房间</option>
                            <option v-for="room in rooms" :key="room.id" :value="room.id">{{ room.label }}</option>
                        </select></label
                    ><label
                        >第 {{ index + 1 }} 间用途<select :aria-label="`第 ${index + 1} 间用途`" v-model="row.gender">
                            <option value="">明确本房用途</option>
                            <option value="MALE">男众</option>
                            <option value="FEMALE">女众</option>
                        </select></label
                    ><label>第 {{ index + 1 }} 间到达<input v-model="row.from" type="date" /></label
                    ><label>第 {{ index + 1 }} 间离开<input v-model="row.to" type="date" /></label>
                </div>
                <el-button @click="rows.splice(index, 1)">移除此待入住房间</el-button>
            </div>
            <div class="form-actions">
                <el-button @click="add">增加一间房</el-button><el-button @click="check">核查按房方案</el-button>
            </div>
        </fieldset>
        <section v-if="preview" class="verification-note" data-testid="unregistered-preview">
            <p>{{ preview.allowed ? '可以确认，实际人数仍为未登记。' : '方案未获准，请处理以下问题。' }}</p>
            <AllocationIssues :issues="preview.issues" /><el-button
                type="primary"
                :disabled="blocked || !preview.allowed"
                @click="confirm"
                >确认按房分配</el-button
            >
        </section>
    </section>
</template>
