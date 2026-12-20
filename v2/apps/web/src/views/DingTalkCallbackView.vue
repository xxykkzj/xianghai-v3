<script setup lang="ts">
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { RequestFailure } from '../api';
import { AUTH_CHALLENGE_KEY, useDingTalkLogin } from '../integrations/dingtalk';
import { callbackInput } from '../integrations/safety';
import OutcomeNotice from '../components/OutcomeNotice.vue';
import PageHeader from '../components/ui/PageHeader.vue';
const router = useRouter(),
    login = useDingTalkLogin(async () => {
        await router.replace('/');
    });
onMounted(async () => {
    let id: string | null = null;
    try {
        id = sessionStorage.getItem(AUTH_CHALLENGE_KEY);
    } catch {
        /* Reject incomplete callback. */
    }
    const input = callbackInput(location.search, id);
    history.replaceState(null, '', location.pathname);
    if (!input) {
        login.failure.value = new RequestFailure(
            'rejected',
            'DINGTALK_REAUTHENTICATE',
            '登录回调不完整或已过期，请重新发起钉钉登录。',
        );
        return;
    }
    await login.exchange(input);
});
</script>
<template>
    <section class="login-panel">
        <PageHeader title="核对钉钉登录" />
        <p v-if="login.busy.value" role="status">正在核对登录，请稍候。</p>
        <OutcomeNotice v-if="login.failure.value" :failure="login.failure.value" /><el-button
            v-if="login.unknown.value"
            :disabled="login.busy.value"
            @click="login.reconcile"
            >核对当前登录会话</el-button
        ><RouterLink v-if="!login.busy.value && !login.unknown.value" to="/login">重新发起登录</RouterLink>
    </section>
</template>
