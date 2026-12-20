<script setup lang="ts">
import { roomLabel } from '../../ledger/form';
import {onBeforeUnmount,onMounted,watch} from 'vue';
import type {RequestFailure} from '../../api';
import RoomCheckoutImpactNotice from './RoomCheckoutImpactNotice.vue';
import {useDepartureDevicePreview,type DepartureDeskSelection} from '../../stays/departure-device';
const props=defineProps<{reservationId:string;input:unknown;disabled:boolean;modelValue:DepartureDeskSelection[];writeFailure?:RequestFailure|null}>();
const emit=defineEmits<{'update:modelValue':[value:DepartureDeskSelection[]]}>(),model=useDepartureDevicePreview();
function refresh(){return model.load(props.reservationId,props.input);}
function update(value:DepartureDeskSelection[]){if(JSON.stringify(value)!==JSON.stringify(props.modelValue))emit('update:modelValue',value);}
watch(()=>JSON.stringify([props.reservationId,props.input]),()=>{update([]);void refresh();},{immediate:true,flush:'sync'});
watch(()=>props.writeFailure,error=>model.rejectImpact(error),{flush:'sync'});
watch(model.selections,update,{flush:'sync'});
function visibility(){if(document.visibilityState==='hidden'){model.clear();update([]);}else void refresh();}
onMounted(()=>document.addEventListener('visibilitychange',visibility));onBeforeUnmount(()=>document.removeEventListener('visibilitychange',visibility));
</script>
<template><section v-if="model.loading.value||model.failure.value||model.rooms.value.length" class="departure-devices" data-testid="departure-device-panel">
<p v-if="model.loading.value" role="status">正在核对本次离店后的设备安排…未选择设备处理不影响登记实际离店。</p>
<p v-if="model.failure.value" class="verification-note" role="status">暂时无法核对离店设备安排。本次仍可登记实际离店，门锁处理留作待办；请稍后到房间门锁核对页处理。</p>
<template v-if="model.rooms.value.length"><h3>离店后的整房门锁退房（可选）</h3><p>后台按本次实际办理范围核对，以下设备房间将没有在住人员。可选择您获授权的桌位并明确确认；未选择或设备离线时仍登记实际离店，门锁处理保留待办。</p>
<fieldset v-for="room in model.rooms.value" :key="room.roomId" :disabled="disabled||model.loading.value"><legend>{{roomLabel(room)}}</legend>
<RoomCheckoutImpactNotice :impact="room.impact"/><label>整房退房桌位<select :aria-label="roomLabel(room)+'整房退房桌位'" :value="model.chosen.value[room.roomId]??''" @change="model.choose(room.roomId,($event.target as HTMLSelectElement).value)"><option value="">暂不选择，保留设备待办</option><option v-for="desk in model.desksFor(room.roomId)" :key="desk.id" :value="desk.id">{{desk.name}} · {{model.online(desk.id)?'设备就绪':'设备待就绪'}}</option></select></label>
<p v-if="!model.desksFor(room.roomId).length">您没有获授权的可用桌位，可继续办理并稍后处理设备待办。</p><p v-else-if="model.chosen.value[room.roomId]&&!model.online(model.chosen.value[room.roomId]!)">此桌位设备尚未就绪，实际离店仍会完成，设备处理留为待办。</p>
<label v-if="model.chosen.value[room.roomId]" class="checkbox-label"><input type="checkbox" :checked="model.confirmed.value[room.roomId]??false" :aria-label="'确认'+roomLabel(room)+'离店后整房门锁退房'" @change="model.confirm(room.roomId,($event.target as HTMLInputElement).checked)"/>确认本次最后实际离开后，由所选桌位执行本房整房门锁退房，使本房全部卡片失效（包括上述其他住宿和未绑定实物卡）</label>
</fieldset><p class="muted">提交时后台再次核对。若仍有人在住或属于历史补记，不发送整房门锁命令；登记离店成功不代表实体卡已经失效。</p></template>
<el-button :disabled="disabled||model.loading.value" @click="refresh">重新核对离店设备安排</el-button>
</section></template>
<style scoped>.departure-devices{min-width:0;margin:1rem 0;padding:1rem;border:1px solid var(--line,#ddd)}label{display:flex;flex-direction:column;gap:.5rem;margin:1rem 0}.checkbox-label{flex-direction:row;align-items:flex-start}select{max-width:100%}p,label,legend,h3{overflow-wrap:anywhere}fieldset{min-width:0}</style>
