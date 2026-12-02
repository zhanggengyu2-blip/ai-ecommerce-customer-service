<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { createApi, STAFF_TOKEN } from '../../features/live/api';
import LiveWorkspace from './LiveWorkspace.vue';
import '../../features/workbench/workbench.css';
import '../../features/preview/color-theme.css';
import './live.css';
declare const __LOCAL_WORKSPACE_ENTRY__: boolean;
const directEntry = import.meta.env.DEV && __LOCAL_WORKSPACE_ENTRY__
  && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  && new URLSearchParams(window.location.search).get('login') !== '1';
const authenticated = ref(!directEntry && !!sessionStorage.getItem(STAFF_TOKEN));
const account = ref(''), password = ref(''), error = ref(''), busy = ref(false);
const api = createApi(() => null);
async function enterWorkspace() {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try {
    const existing = sessionStorage.getItem(STAFF_TOKEN);
    if (existing) {
      const response = await fetch('/api/auth/me', { headers: { Authorization: `Bearer ${existing}` }, cache: 'no-store' });
      if (response.ok) { authenticated.value = true; return; }
      if (response.status !== 401) throw new Error('本地账号暂不可用，请检查后端服务后重试');
      sessionStorage.removeItem(STAFF_TOKEN);
    }
    const response = await fetch('/api/auth/local-session', {
      method: 'POST', headers: { 'X-Local-Entry': '1' }, cache: 'no-store',
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.access_token !== 'string' || !result.access_token) {
      throw new Error(result?.detail?.message || '暂时无法进入工作台，请稍后重试');
    }
    sessionStorage.setItem(STAFF_TOKEN, result.access_token); authenticated.value = true;
  } catch (e) { error.value = e instanceof Error ? e.message : '暂时无法进入工作台，请稍后重试'; }
  finally { busy.value = false; }
}
onMounted(() => { if (directEntry) void enterWorkspace(); });
async function login() {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try {
    const result = await api<{access_token: string}>('/api/auth/login', { account: account.value, password: password.value });
    sessionStorage.setItem(STAFF_TOKEN, result.access_token); password.value = ''; authenticated.value = true;
  } catch (e) { error.value = (e as Error).message; } finally { busy.value = false; }
}
function leave(message = '') { sessionStorage.removeItem(STAFF_TOKEN); authenticated.value = false; error.value = message; }
function expired(event: Event) { leave((event as CustomEvent<string>).detail); }
window.addEventListener('foundation-session-expired', expired);
onUnmounted(() => window.removeEventListener('foundation-session-expired', expired));
</script>
<template>
  <LiveWorkspace v-if="authenticated" @logout="leave()" />
  <div v-else-if="directEntry" class="live-login">
    <div class="live-login-card" aria-live="polite">
      <div class="live-symbol">禾</div>
      <h1>统一客服与售后中心</h1>
      <p v-if="busy" role="status">正在进入工作台…</p>
      <template v-else>
        <p v-if="error" role="alert" class="live-error">{{ error }}</p>
        <button class="wb-btn primary" @click="enterWorkspace">{{ error ? '重试' : '进入工作台' }}</button>
      </template>
    </div>
  </div>
  <div v-else class="live-login"><form class="live-login-card" @submit.prevent="login"><div class="live-symbol">禾</div><h1>登录客服工作台</h1><p>每次沟通，都有记录可循。</p><label>客服账号<input v-model="account" autocomplete="username" required maxlength="120" placeholder="请输入客服账号" /></label><label>密码<input v-model="password" type="password" autocomplete="current-password" required placeholder="请输入密码" /></label><p v-if="error" role="alert" class="live-error">{{error}}</p><button class="wb-btn primary" :disabled="busy">{{busy?'正在登录…':'登录'}}</button></form></div>
</template>
