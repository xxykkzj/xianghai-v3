<script setup lang="ts">
import { ref } from 'vue';
import type { DingTalkFlow } from '@hms/contracts';
import { request } from '../api';
const props = defineProps<{ flow: DingTalkFlow; disabled: boolean }>();
const emit = defineEmits<{ code: [string]; failure: [unknown] }>();
const staffId = ref('00000000-0000-4000-8000-000000000002'),
    issuing = ref(false);
const codeSchema = {
    parse(value: unknown): { code: string } {
        if (
            typeof value !== 'object' ||
            value === null ||
            !('code' in value) ||
            typeof value.code !== 'string' ||
            !value.code
        )
            throw new Error('合成码无效');
        return { code: value.code };
    },
};
async function login() {
    if (issuing.value || props.disabled) return;
    issuing.value = true;
    try {
        const result = await request('/api/dev/dingtalk/code', codeSchema, {
            method: 'POST',
            body: { staffId: staffId.value, flow: props.flow },
            idempotencyKey: crypto.randomUUID(),
        });
        emit('code', result.code);
    } catch (error: unknown) {
        emit('failure', error);
    } finally {
        issuing.value = false;
    }
}
</script>
<template>
    <div class="development-login">
        <p class="development-note">合成钉钉适配器 · 不连接真实钉钉</p>
        <label
            >钉钉合成身份<select aria-label="钉钉合成身份" v-model="staffId" :disabled="disabled || issuing">
                <option value="00000000-0000-4000-8000-000000000001">合成管理员</option>
                <option value="00000000-0000-4000-8000-000000000002">合成前台</option>
                <option value="00000000-0000-4000-8000-000000000003">合成保洁</option>
                <option value="00000000-0000-4000-8000-000000000004">合成待授权</option>
            </select></label
        ><el-button :disabled="disabled || issuing" @click="login">使用合成钉钉身份登录</el-button>
    </div>
</template>
