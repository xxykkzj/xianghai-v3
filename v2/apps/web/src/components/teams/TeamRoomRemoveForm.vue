<script setup lang="ts">
import { roomLabel } from '../../ledger/form';
import { computed, ref, shallowRef } from 'vue';
import { TeamRoomRemoveSchema, type Reservation, type RoomStay } from '@hms/contracts';
import { RequestFailure } from '../../api';
import { shanghaiInputToInstant } from '../../stays/time';
import OccurrenceFields from '../stays/OccurrenceFields.vue';
import OutcomeNotice from '../OutcomeNotice.vue';
import DepartureDevicePanel from '../stays/DepartureDevicePanel.vue';
import type {DepartureDeskSelection} from '../../stays/departure-device';
const props=defineProps<{reservation:Reservation;stay:RoomStay;kind:'UNUSED'|'CHECKOUT';disabled:boolean;writeFailure?:RequestFailure|null}>();const emit=defineEmits<{close:[];submit:[command:{url:string;body:unknown}]}>();const reason=ref('');const backfill=ref(false);const occurredAt=ref('');const backfillReason=ref('');const failure=shallowRef<RequestFailure|null>(null);const outstanding=computed(()=>props.stay.cardSafety?.outstandingCardIds.length??0);
const deviceCheckouts=ref<DepartureDeskSelection[]>([]);
const departureInput=computed(()=>props.kind==='CHECKOUT'&&!backfill.value&&!props.stay.capacityRetained?{operation:'CHECK_OUT',expectedVersion:props.reservation.version,selections:[{scope:'ROOM',stayId:props.stay.id,expectedStayVersion:props.stay.version}],occurrence:{kind:'NOW'}}:null);
function submit(){try {const parsed=TeamRoomRemoveSchema.safeParse({expectedVersion:props.reservation.version,expectedStayVersion:props.stay.version,kind:props.kind,reason:reason.value,...(props.kind==='CHECKOUT'&&!backfill.value&&deviceCheckouts.value.length?{deviceCheckouts:deviceCheckouts.value}:{}),occurrence:backfill.value?{kind:'BACKFILL',occurredAt:shanghaiInputToInstant(occurredAt.value),reason:backfillReason.value}:{kind:'NOW'}});if(!parsed.success){failure.value=new RequestFailure('rejected','VALIDATION_ERROR','请填写办理原因，并核对补登记时间。');return;}emit('submit',{url:`/api/reservations/${props.reservation.id}/team-rooms/${props.stay.id}/remove`,body:parsed.data});}catch{failure.value=new RequestFailure('rejected','VALIDATION_ERROR','请填写有效的北京时间与补登记原因。');}}
</script>
<template>
  <section class="inventory-panel team-remove-form"><div class="roster-heading"><h3>{{roomLabel(stay)}} · {{kind==='UNUSED'?'未用撤回':'用过退房'}}</h3><el-button :disabled="disabled" @click="emit('close')">关闭团队减房</el-button></div>
    <p>{{kind==='UNUSED'?'仅用于从未实际使用的房间。填写原因后释放本房，不产生清扫。':'实际用过的房间按退房保留历史并产生清扫，其他房间不受影响。'}}</p>
    <p v-if="outstanding" class="verification-note" role="alert">本段还有 {{outstanding}} 张已发或遗失房卡未处理，团队减房必须先逐张收回或核实注销。<RouterLink :to="`/key-cards?stay=${stay.id}`">处理本段房卡</RouterLink></p>
    <OutcomeNotice v-if="failure" :failure="failure"/><fieldset :disabled="disabled"><label>团队减房原因<textarea v-model="reason" maxlength="500" rows="2"/></label><OccurrenceFields v-model:backfill="backfill" v-model:occurred-at="occurredAt" v-model:reason="backfillReason"/><DepartureDevicePanel v-if="kind==='CHECKOUT'" v-model="deviceCheckouts" :reservation-id="reservation.id" :input="departureInput" :write-failure="writeFailure??null" :disabled="disabled"/><el-button type="primary" :disabled="!reason.trim()||outstanding>0||!stay.cardSafety" @click="submit">{{kind==='UNUSED'?'确认未用撤回':'确认用过退房'}}</el-button></fieldset>
  </section>
</template>
