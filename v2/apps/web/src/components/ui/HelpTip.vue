<script setup lang="ts">
import { ref, useId } from 'vue';
import type { PopoverInstance } from 'element-plus';

defineProps<{ title: string }>();
const popover = ref<PopoverInstance>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);
const descriptionId = `help-tip-${useId()}`;
function close() {
  popover.value?.hide();
  trigger.value?.focus();
}
function onEscape(event: KeyboardEvent) {
  if (!open.value) return;
  event.stopPropagation();
  event.preventDefault();
  close();
}
</script>

<template>
  <el-popover ref="popover" :title="title" trigger="click" placement="bottom-start" :width="320" popper-class="help-tip-popover" @before-enter="open = true" @after-leave="open = false">
    <template #reference>
      <span class="help-tip-reference">
        <button ref="trigger" type="button" class="help-tip-trigger" :aria-label="title" :aria-expanded="open" :aria-describedby="open ? descriptionId : undefined" @keydown.esc="onEscape">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 0 1 5 .5c0 1.8-2.5 2-2.5 4M12 17h.01" /></svg>
        </button>
      </span>
    </template>
    <div :id="descriptionId" class="help-tip-content" @keydown.esc="onEscape"><slot /></div>
  </el-popover>
</template>

<style scoped>
.help-tip-reference { display: inline-flex; }
.help-tip-trigger { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 28px; height: 28px; padding: var(--space-1); border: 0; border-radius: var(--radius); color: var(--temple-muted); background: transparent; cursor: pointer; }
.help-tip-trigger:hover, .help-tip-trigger[aria-expanded='true'] { color: var(--temple-blue); background: var(--temple-blue-soft); }
.help-tip-trigger svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.help-tip-content { color: var(--temple-ink); line-height: 1.6; white-space: pre-line; overflow-wrap: anywhere; }
</style>
