<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps<{ modelValue: boolean; title: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();
const open = computed({ get: () => props.modelValue, set: (value: boolean) => emit('update:modelValue', value) });
const mobile = ref(false);
let query: MediaQueryList | undefined;
function updateSize() { mobile.value = query?.matches ?? false; }
onMounted(() => {
  query = window.matchMedia('(max-width: 767px)');
  updateSize();
  query.addEventListener('change', updateSize);
});
onBeforeUnmount(() => query?.removeEventListener('change', updateSize));
</script>

<template>
  <el-drawer v-model="open" :title="title" direction="rtl" :size="mobile ? '100%' : '480px'" class="detail-drawer" append-to-body destroy-on-close><slot /></el-drawer>
</template>
