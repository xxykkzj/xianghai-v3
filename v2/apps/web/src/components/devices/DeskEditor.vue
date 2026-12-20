<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Building, DeviceDesk, StaffSummary } from '@hms/contracts';
import { eligibleDeskStaff } from '../../devices/presentation';
import type { DeskDraft } from '../../devices/desk-form';
const props = defineProps<{ desk: DeviceDesk | null; buildings: readonly Building[]; staff: readonly StaffSummary[]; disabled: boolean }>();
const emit = defineEmits<{ save: [draft: DeskDraft]; cancel: [] }>();
const draft = ref<DeskDraft>({ name: props.desk?.name ?? '', active: props.desk?.active ?? true, buildingIds: [...(props.desk?.buildingIds ?? [])], staffIds: [...(props.desk?.staffIds ?? [])] });
const buildings = computed(() => props.buildings.filter(item => !item.archived || draft.value.buildingIds.includes(item.id)));
const staff = computed(() => props.staff.filter(item => eligibleDeskStaff(item) || draft.value.staffIds.includes(item.id)));
const missingBuildings = computed(() => draft.value.buildingIds.filter(id => !props.buildings.some(item => item.id === id)));
const missingStaff = computed(() => draft.value.staffIds.filter(id => !props.staff.some(item => item.id === id)));
</script>
<template>
<form class="inventory-panel device-editor" @submit.prevent="emit('save', draft)">
    <fieldset :disabled="disabled">
        <legend>{{ desk ? '编辑桌位' : '新增桌位' }}</legend>
        <label>桌位名称<input v-model="draft.name" maxlength="80" required autocomplete="off" /></label>
        <label v-if="desk" class="checkbox-label"><input v-model="draft.active" type="checkbox" />桌位启用</label>
        <fieldset><legend>可用楼栋（至少选择一栋）</legend>
            <label v-for="item in buildings" :key="item.id" class="checkbox-label"><input v-model="draft.buildingIds" type="checkbox" :value="item.id" />{{ item.name }}<span v-if="item.archived">（已归档，请取消）</span></label>
            <label v-for="id in missingBuildings" :key="id" class="checkbox-label"><input v-model="draft.buildingIds" type="checkbox" :value="id" />楼栋名称不可用：{{ id }}（请取消）</label>
        </fieldset>
        <fieldset><legend>可使用此桌位的员工</legend>
            <p class="muted">请选择已启用的前台或管理员。管理员执行设备命令时也需要分配到此桌位。</p>
            <label v-for="item in staff" :key="item.id" class="checkbox-label"><input v-model="draft.staffIds" type="checkbox" :value="item.id" />{{ item.name }}<span v-if="!eligibleDeskStaff(item)">（当前不可分配，请取消）</span></label>
            <label v-for="id in missingStaff" :key="id" class="checkbox-label"><input v-model="draft.staffIds" type="checkbox" :value="id" />员工姓名不可用：{{ id }}（请取消）</label>
            <p v-if="!staff.length && !missingStaff.length" class="muted">暂无可分配员工；可以先保存桌位。</p>
        </fieldset>
        <p class="verification-note">楼栋和员工范围用于限制桌位的使用。停用桌位后，其设备不能继续办理命令。</p>
        <div class="form-actions"><el-button native-type="submit" type="primary">保存桌位</el-button><el-button @click="emit('cancel')">取消编辑桌位</el-button></div>
    </fieldset>
</form>
</template>
<style scoped>
.device-editor { min-width: 0; }
fieldset { border: 1px solid var(--line, #ddd); padding: 1rem; min-width: 0; }
label { display: flex; gap: .5rem; margin: .6rem 0; overflow-wrap: anywhere; }
label:not(.checkbox-label) { flex-direction: column; }
input:not([type=checkbox]) { min-width: 0; width: 100%; box-sizing: border-box; }
</style>
