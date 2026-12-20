<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { useRouter } from 'vue-router';
import { PersonWriteResponseSchema, type CreatePerson, type UpdatePerson } from '@hms/contracts';
import PersonForm from '../components/people/PersonForm.vue';
import ProtectedOperationNotice from '../components/ProtectedOperationNotice.vue';
import { usePeopleOperation } from '../people/api';
const router = useRouter();
const operation = usePeopleOperation('new', async body => { const result = PersonWriteResponseSchema.parse(body); await router.replace(`/people/${result.personId}${result.matchedExisting ? '?matched=true' : ''}`); });
async function save(input: CreatePerson | UpdatePerson) { await operation.run('/api/people', input, PersonWriteResponseSchema); }
</script>
<template><section><PageHeader title="建立客档" description="无证件也可建档，可靠匹配时打开已有客档。" help="没有证件也可建立客档。若证件与已有客档可靠匹配，将返回已有客档供核对，不覆盖其资料。"><template #actions><RouterLink to="/people">返回客档</RouterLink></template></PageHeader><ProtectedOperationNotice :operation="operation" /><div class="inventory-panel"><PersonForm :disabled="operation.blocked.value" @save="save" /></div></section></template>
