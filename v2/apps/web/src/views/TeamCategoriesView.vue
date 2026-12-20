<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { onMounted, onBeforeUnmount, ref, shallowRef } from 'vue';
import { TeamCategoriesResponseSchema, TeamCategoryResponseSchema, CreateTeamCategorySchema, UpdateTeamCategorySchema, type TeamCategory } from '@hms/contracts';
import { request, toFailure, RequestFailure } from '../api';
import { useProtectedOperation } from '../reservations/operation';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
const categories=ref<TeamCategory[]>([]);const selected=ref('');const name=ref('');const newName=ref('');const loading=ref(false);const failure=shallowRef<RequestFailure|null>(null);let sequence=0;let controller:AbortController|null=null;
const operation=useProtectedOperation('team-categories',async body=>{const result=TeamCategoryResponseSchema.parse(body);++sequence;controller?.abort();loading.value=false;const index=categories.value.findIndex(item=>item.id===result.category.id);if(index>=0)categories.value[index]=result.category;else categories.value.push(result.category);selected.value=result.category.id;name.value=result.category.name;newName.value='';operation.success.value='团队类别已保存，原订单类别快照保持不变。';});
async function load(){const current=++sequence;controller?.abort();controller=new AbortController();loading.value=true;failure.value=null;try{const data=await request('/api/team-categories',TeamCategoriesResponseSchema,{signal:controller.signal});if(current===sequence)categories.value=data.categories;}catch(error:unknown){if(current===sequence)failure.value=toFailure(error);}finally{if(current===sequence)loading.value=false;}}
function choose(){name.value=categories.value.find(item=>item.id===selected.value)?.name??'';}
async function save(create=false){const item=categories.value.find(row=>row.id===selected.value);const parsed=create?CreateTeamCategorySchema.safeParse({name:newName.value}):UpdateTeamCategorySchema.safeParse({expectedVersion:item?.version,name:name.value});if(!parsed.success){failure.value=new RequestFailure('rejected','VALIDATION_ERROR','请选择类别并填写名称，名称不得含证件号或联系电话。');return;}await operation.run(create?'/api/team-categories':`/api/team-categories/${selected.value}`,parsed.data,TeamCategoryResponseSchema,create?'POST':'PUT');}
async function archive(){const item=categories.value.find(row=>row.id===selected.value);if(item)await operation.run(`/api/team-categories/${item.id}/archive`,{expectedVersion:item.version},TeamCategoryResponseSchema);}
onMounted(load);onBeforeUnmount(()=>{++sequence;controller?.abort();});
</script>
<template>
  <section><PageHeader title="团队类别" description="维护可选类别。改名或归档不会改写历史订单，当次订单更换类别时才采用新名称。">
            <template #actions><el-button :disabled="operation.blocked.value" :loading="loading" @click="load">刷新类别</el-button></template>
        </PageHeader><ProtectedOperationNotice :operation="operation"/><OutcomeNotice v-if="failure" :failure="failure"/>
    <fieldset class="inventory-panel inventory-form" :disabled="loading||operation.blocked.value"><legend>新增类别</legend><label>新团队类别名称<input v-model="newName" maxlength="100"/></label><el-button type="primary" :disabled="!newName.trim()" @click="save(true)">新增团队类别</el-button></fieldset>
    <fieldset class="inventory-panel inventory-form" :disabled="loading||operation.blocked.value"><legend>现有类别</legend><label>管理团队类别<select aria-label="管理团队类别" v-model="selected" @change="choose"><option value="">请选择类别</option><option v-for="category in categories" :key="category.id" :value="category.id">{{category.name}}{{category.archived?'（已归档）':''}}</option></select></label><label>团队类别名称<input v-model="name" maxlength="100"/></label><div class="form-actions"><el-button :disabled="!selected||!name.trim()||categories.find(row=>row.id===selected)?.archived" @click="save(false)">保存团队类别</el-button><el-button :disabled="!selected||categories.find(row=>row.id===selected)?.archived" @click="archive">归档团队类别</el-button></div></fieldset>
  </section>
</template>
