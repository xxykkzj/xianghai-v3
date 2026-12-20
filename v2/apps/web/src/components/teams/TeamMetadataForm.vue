<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, shallowRef } from 'vue';
import { TeamCategoriesResponseSchema, type ReservationMode } from '@hms/contracts';
import { request, toFailure, type RequestFailure } from '../../api';
import OutcomeNotice from '../OutcomeNotice.vue';
const props=defineProps<{team:{name:string;categoryId:string}|null|undefined;mode:ReservationMode;locked:boolean}>();
const emit=defineEmits<{'update:team':[value:{name:string;categoryId:string}];'update:mode':[value:ReservationMode]}>();
const categories=ref<ReturnType<typeof TeamCategoriesResponseSchema.parse>['categories']>([]);const failure=shallowRef<RequestFailure|null>(null);
const controller=new AbortController();
function update(field:'name'|'categoryId',event:Event){emit('update:team',{name:props.team?.name??'',categoryId:props.team?.categoryId??'',[field]:(event.target as HTMLInputElement).value});}
onMounted(async()=>{try{categories.value=(await request('/api/team-categories',TeamCategoriesResponseSchema,{signal:controller.signal})).categories;}catch(error:unknown){if(!controller.signal.aborted)failure.value=toFailure(error);}});
onBeforeUnmount(()=>controller.abort());
</script>
<template>
  <section class="team-metadata span-full">
    <OutcomeNotice v-if="failure" :failure="failure" />
    <div class="reservation-fields"><label>团队名称<input :value="team?.name??''" maxlength="100" required autocomplete="off" @input="update('name',$event)" /></label>
      <label>团队类别<select aria-label="团队类别" :value="team?.categoryId??''" required @change="update('categoryId',$event)"><option value="" disabled>请选择类别</option><option v-for="category in categories.filter(item=>!item.archived||item.id===team?.categoryId)" :key="category.id" :value="category.id">{{category.name}}{{category.archived?'（已归档）':''}}</option></select></label>
      <label>团队管理方式<select aria-label="团队管理方式" :value="mode" :disabled="locked" @change="emit('update:mode',($event.target as HTMLSelectElement).value as ReservationMode)"><option value="PERSON">按人分房</option><option value="ROOM_BLOCK">团队按房管理</option></select></label>
    </div>
    <p data-testid="team-mode-explanation" class="verification-note">{{mode==='ROOM_BLOCK'?'完整名单与房间独立保存，不记录谁住哪间。每间房声明男众或女众，名单人数不等于实际在住人数。':'按人安排床位与房间，可以按本批成员和性别给出建议，未分房者继续保留在名单中。'}}{{locked?' 此订单的管理方式已固定。':''}}</p>
  </section>
</template>
