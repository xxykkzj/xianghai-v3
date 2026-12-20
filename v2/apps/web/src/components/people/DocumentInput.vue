<script setup lang="ts">
import { computed } from 'vue';
import type { DocumentAction, ProtectedDocument } from '@hms/contracts';
const props = defineProps<{ modelValue: DocumentAction; existing?: ProtectedDocument | undefined; label?: string; legacy?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: DocumentAction] }>();
const action = computed({ get: () => props.modelValue.action, set: (value: DocumentAction['action']) => emit('update:modelValue', value === 'SET' ? { action: 'SET', type: 'CN_ID', number: '' } : { action: value }) });
function setType(event: Event) { if (props.modelValue.action === 'SET') emit('update:modelValue', { ...props.modelValue, type: (event.target as HTMLSelectElement).value as 'CN_ID' }); }
function setNumber(event: Event) { if (props.modelValue.action === 'SET') emit('update:modelValue', { ...props.modelValue, number: (event.target as HTMLInputElement).value }); }
</script>
<template><div class="identity-editor"><p v-if="existing?.protected" class="muted">已登记证件：{{ existing.masked }}</p><label>{{ label ?? '证件处理' }}<select v-model="action" :aria-label="label ?? '证件处理'"><option value="KEEP">{{ legacy ? '保留已有证件核对摘要' : existing?.protected ? '保留已登记证件' : '不填写证件' }}</option><option value="SET">填写或更正证件</option><option v-if="existing?.protected||legacy" value="CLEAR">清除已登记证件</option></select></label><template v-if="modelValue.action==='SET'"><label>证件类型<select :value="modelValue.type" aria-label="证件类型" @change="setType"><option value="CN_ID">居民身份证</option><option value="PASSPORT">护照</option><option value="HK_MACAO_PERMIT">港澳通行证</option><option value="TAIWAN_PERMIT">台湾通行证</option></select></label><label>证件号码（可选）<input :value="modelValue.number" maxlength="64" autocomplete="off" spellcheck="false" @input="setNumber" /></label></template><p class="muted">未提供证件也可建档。证件只填写在此专用字段，保存后默认打码；不会写入浏览器存储。</p></div></template>
