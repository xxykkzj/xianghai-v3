<script setup lang="ts">
import { ref, watch } from 'vue';
import { CreatePersonSchema, UpdatePersonSchema, type Person, type CreatePerson, type UpdatePerson, type DocumentAction } from '@hms/contracts';
import DocumentInput from './DocumentInput.vue';
const props = defineProps<{ person?: Person; disabled?: boolean }>();
const emit = defineEmits<{ save: [value: CreatePerson | UpdatePerson] }>();
const name = ref(''), gender = ref(''), phone = ref(''), preferences = ref(''), remarks = ref(''), document = ref<DocumentAction>({ action: 'KEEP' }), problem = ref('');
watch(() => props.person, person => { name.value = person?.name ?? ''; gender.value = person?.gender ?? ''; phone.value = person?.phone ?? ''; preferences.value = person?.preferences.join('、') ?? ''; remarks.value = person?.remarks ?? ''; document.value = { action: 'KEEP' }; problem.value = ''; }, { immediate: true });
function save() {
  const fields = { name: name.value, gender: gender.value || null, phone: phone.value || null, preferences: preferences.value.split(/[、,，\n]/u).map(value => value.trim()).filter(Boolean), remarks: remarks.value };
  const parsed = props.person ? UpdatePersonSchema.safeParse({ ...fields, expectedVersion: props.person.version, document: document.value }) : CreatePersonSchema.safeParse({ ...fields, document: document.value.action === 'SET' ? { type: document.value.type, number: document.value.number } : null });
  if (!parsed.success) { problem.value = parsed.error.issues[0]?.message ?? '请核对客档资料。'; return; }
  problem.value = ''; emit('save', parsed.data);
}
</script>
<template><form class="inventory-form" @submit.prevent="save"><fieldset :disabled="disabled"><legend>{{ person ? '编辑当前客档' : '新建客档' }}</legend><p class="muted">客档更新不会改写已经保存的订单名单与住宿记录。清除或更正客档证件，也不会清除原订单的证件核对依据。</p><label>姓名<input v-model="name" required maxlength="100" autocomplete="off" /></label><label>性别<select v-model="gender"><option value="">未提供</option><option value="MALE">男众</option><option value="FEMALE">女众</option></select></label><label>联系电话<input v-model="phone" type="tel" maxlength="40" autocomplete="off" /></label><DocumentInput v-model="document" :existing="person?.document" /><label>偏好标签（用顿号分隔）<input v-model="preferences" maxlength="620" autocomplete="off" placeholder="如：安静、靠近电梯" /></label><label>客档备注<textarea v-model="remarks" rows="3" maxlength="2000" autocomplete="off" /></label><p v-if="problem" role="alert" class="danger-text">{{ problem }}</p><div class="form-actions"><el-button native-type="submit" type="primary">{{ person ? '保存客档' : '建立客档' }}</el-button></div></fieldset></form></template>
