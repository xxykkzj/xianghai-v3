<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import { DingTalkConfigSchema, type DingTalkFlow, type DingTalkChallengeResponse } from '@hms/contracts';
import { RequestFailure, toFailure } from '../../api';
import { useLatestRead } from '../../integrations/read';
import { authorizationTarget } from '../../integrations/safety';
import { useDingTalkLogin } from '../../integrations/dingtalk';
import { requestDingTalkCode } from '../../integrations/dingtalk-bridge';
import OutcomeNotice from '../OutcomeNotice.vue';
const Synthetic = import.meta.env.DEV ? defineAsyncComponent(() => import('../../dev/DevelopmentDingTalk.vue')) : null;
const router = useRouter(),
    config = useLatestRead(DingTalkConfigSchema),
    login = useDingTalkLogin(async () => {
        await router.replace('/');
    });
const current = shallowRef<DingTalkChallengeResponse['challenge'] | null>(null),
    flow = ref<DingTalkFlow>('PC_OAUTH'),
    authorizationUrl = ref<string | null>(null);
async function begin(value: DingTalkFlow) {
    flow.value = value;
    current.value = null;
    authorizationUrl.value = null;
    const result = await login.challenge(value);
    if (!result) return;
    current.value = result;
    const environment = config.value.value?.environment;
    if (environment === 'SYNTHETIC') return;
    if (value === 'PC_OAUTH') {
        authorizationUrl.value = authorizationTarget(result.authorizationUrl, environment ?? 'UNCONFIGURED');
        if (!authorizationUrl.value)
            login.failure.value = new RequestFailure(
                'rejected',
                'AUTHORIZATION_URL_INVALID',
                '授权地址未通过安全核对，请联系管理员。',
            );
        return;
    }
    const currentConfig = config.value.value;
    if (!currentConfig) return;
    try {
        const code = await requestDingTalkCode(currentConfig);
        if (current.value?.id === result.id)
            await login.exchange({ challengeId: result.id, state: result.state, code });
    } catch (error: unknown) {
        login.failure.value = toFailure(error);
    }
}
async function syntheticCode(code: string) {
    const challenge = current.value;
    if (challenge) await login.exchange({ challengeId: challenge.id, state: challenge.state, code });
}
onMounted(() => config.load('/api/auth/dingtalk/config'));
onBeforeUnmount(() => {
    current.value = null;
    authorizationUrl.value = null;
});
</script>
<template>
    <section class="development-login">
        <h2>钉钉员工登录</h2>
        <OutcomeNotice v-if="config.failure.value" :failure="config.failure.value" /><OutcomeNotice
            v-if="login.failure.value"
            :failure="login.failure.value"
        />
        <p v-if="config.value.value && !config.value.value.configured" class="verification-note">
            钉钉登录配置尚未就绪，请联系管理员。
        </p>
        <div v-if="config.value.value?.configured" class="form-actions">
            <el-button
                v-if="config.value.value.flows.includes('H5_SILENT')"
                :disabled="login.busy.value || login.unknown.value"
                @click="begin('H5_SILENT')"
                >钉钉内登录</el-button
            ><el-button
                v-if="config.value.value.flows.includes('PC_OAUTH')"
                :disabled="login.busy.value || login.unknown.value"
                @click="begin('PC_OAUTH')"
                >电脑钉钉扫码登录</el-button
            >
        </div>
        <a v-if="authorizationUrl" :href="authorizationUrl" rel="noreferrer" class="text-link">前往钉钉官方授权页面</a
        ><component
            :is="Synthetic"
            :key="current?.id"
            v-if="Synthetic && current && config.value.value?.environment === 'SYNTHETIC'"
            :flow="flow"
            :disabled="login.busy.value || login.unknown.value"
            @code="syntheticCode"
            @failure="login.failure.value = toFailure($event)"
        /><el-button v-if="login.unknown.value" :disabled="login.busy.value" @click="login.reconcile"
            >核对当前登录会话</el-button
        >
    </section>
</template>
