<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { StaySettingsResponseSchema, UpdateStaySettingsSchema, type StaySettings } from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../api';
import { useProtectedOperation } from '../reservations/operation';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';
const settings = shallowRef<StaySettings | null>(null); const expiry=ref(''); const reason=ref('');
const failure=shallowRef<RequestFailure|null>(null);const loading=ref(false);let sequence=0;let controller:AbortController|null=null;
function apply(value:StaySettings) { settings.value=value;expiry.value=value.cardExpiryLocalTime??'';reason.value=''; }
const operation=useProtectedOperation('stay-settings',async(body)=>{++sequence;controller?.abort();loading.value=false;apply(StaySettingsResponseSchema.parse(body).settings);operation.success.value='房卡失效时间已保存。';});
async function load(){const current=++sequence;controller?.abort();controller=new AbortController();loading.value=true;failure.value=null;try{const response=await request('/api/stay-settings',StaySettingsResponseSchema,{signal:controller.signal});if(current===sequence)apply(response.settings);}catch(error:unknown){if(current===sequence)failure.value=toFailure(error);}finally{if(current===sequence)loading.value=false;}}
async function save(){if(!settings.value||operation.blocked.value)return;const parsed=UpdateStaySettingsSchema.safeParse({expectedVersion:settings.value.version,cardExpiryLocalTime:expiry.value||null,reason:reason.value});if(!parsed.success){failure.value=new RequestFailure('rejected','VALIDATION_ERROR','请填写有效的北京时间和修改原因。');return;}await operation.run('/api/stay-settings',parsed.data,StaySettingsResponseSchema,'PUT');}
onMounted(load);onBeforeUnmount(()=>{++sequence;controller?.abort();});
</script>
<template><section><PageHeader title="房卡失效时间" description="失效时刻按北京时间计算。更改会记录操作者和原因。">
            <template #actions><el-button :disabled="operation.blocked.value" :loading="loading" @click="load">重新读取设置</el-button></template>
        </PageHeader><ProtectedOperationNotice :operation="operation"/><OutcomeNotice v-if="failure" :failure="failure"/>
<form v-if="settings" class="inventory-panel stay-settings" @submit.prevent="save"><fieldset :disabled="loading||operation.blocked.value"><legend>房卡有效期</legend><label>房卡离店失效时刻（北京时间，可不设）<input v-model="expiry" type="time"/></label><p class="muted">人工登记仍须填写实体卡的真实有效期；此设置不会修改已经发出的卡。</p><label>修改原因<input v-model="reason" maxlength="500" required autocomplete="off"/></label><div class="form-actions"><el-button native-type="submit" type="primary" :disabled="!reason.trim()">保存房卡失效时间</el-button></div></fieldset></form></section></template>
