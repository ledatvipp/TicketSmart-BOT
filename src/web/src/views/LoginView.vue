<script setup>
import { ref, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ConfigAPI } from '../api/endpoints';
import { useAuth } from '../stores/auth';
import StButton from '../components/StButton.vue';

const route = useRoute();
const router = useRouter();
const auth = useAuth();

const loginUrl = ref('');
const localLoginEnabled = ref(false);
const showLocalLogin = ref(false);
const username = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');

onMounted(async () => {
  try {
    const data = await ConfigAPI.publicConfig();
    loginUrl.value = data.loginUrl;
    localLoginEnabled.value = !!data.localLoginEnabled;
    if (localLoginEnabled.value) {
      showLocalLogin.value = true;
    }
  } catch {
    error.value = 'Không kết nối được tới Backend API. Hãy chắc chắn backend đang hoạt động!';
  }
});

const onDiscordLogin = () => {
  if (route.query.redirect) {
    sessionStorage.setItem('login_redirect', String(route.query.redirect));
  }
};

const handleLocalLogin = async () => {
  if (!username.value || !password.value) {
    error.value = 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu';
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    await auth.loginLocal(username.value, password.value);
    const redirect = route.query.redirect ? String(route.query.redirect) : '/dashboard';
    router.replace(redirect);
  } catch (err) {
    error.value = err.response?.data?.message || 'Đăng nhập không thành công';
  } finally {
    loading.value = false;
  }
};
</script>

<template>
  <div class="login-shell">
    <div class="login-card">
      <div class="login-glow-border"></div>
      <span class="login-emoji">🎫</span>
      <h1>Ticket Hub</h1>
      <p>Hệ thống hỗ trợ Ticket Discord thông minh · Realtime · Bảo mật</p>

      <div v-if="route.query.redirect" style="margin-bottom: 16px; padding: 8px 12px; background: rgba(157, 123, 255, 0.12); border-radius: var(--r-sm); font-size: 13px; color: var(--primary);">
        ℹ️ Vui lòng đăng nhập quyền Staff / Admin để tiếp tục.
      </div>

      <!-- Local Login Form -->
      <form v-if="localLoginEnabled && showLocalLogin" @submit.prevent="handleLocalLogin" style="display: flex; flex-direction: column; gap: 12px; margin-bottom: 16px; text-align: left;">
        <div>
          <label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; color: var(--outline);">TÊN ĐĂNG NHẬP</label>
          <input
            v-model="username"
            type="text"
            placeholder="admin"
            class="input"
            required
            autocomplete="username"
            style="width: 100%;"
          />
        </div>
        <div>
          <label style="display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; color: var(--outline);">MẬT KHẨU</label>
          <input
            v-model="password"
            type="password"
            placeholder="••••••••"
            class="input"
            required
            autocomplete="current-password"
            style="width: 100%;"
          />
        </div>
        <StButton type="submit" variant="primary" :loading="loading" style="width: 100%; margin-top: 4px;">
          Đăng nhập nội bộ
        </StButton>
      </form>

      <div v-if="localLoginEnabled" style="display: flex; align-items: center; gap: 10px; margin: 10px 0 16px;">
        <div style="flex: 1; height: 1px; background: var(--border);"></div>
        <span style="font-size: 11px; color: var(--outline); text-transform: uppercase;">hoặc</span>
        <div style="flex: 1; height: 1px; background: var(--border);"></div>
      </div>

      <a v-if="loginUrl" :href="loginUrl" @click="onDiscordLogin" style="text-decoration: none; width: 100%;">
        <button class="btn btn-secondary btn-lg login-btn" style="width: 100%; gap: 12px;">
          <svg width="20" height="20" viewBox="0 0 71 55" fill="currentColor">
            <path d="M60.1 4.9A58.5 58.5 0 0045.7.4a.2.2 0 00-.2.1l-2 4.4a54 54 0 00-16.3 0L25.2.5a.2.2 0 00-.2-.1 58.4 58.4 0 00-14.4 4.5.2.2 0 00-.1.1A60 60 0 00.1 45.5a.2.2 0 00.1.2 58.8 58.8 0 0017.7 9 .2.2 0 00-.2-.1 42 42 0 003.6-5.9.2.2 0 00-.1-.3 38.7 38.7 0 01-5.6-2.6.2.2 0 010-.3l1.1-.9a.2.2 0 01.2 0 41.9 41.9 0 0036.4 0 .2.2 0 01.2 0l1.1.9a.2.2 0 010 .3 36.3 36.3 0 01-5.6 2.6.2.2 0 00-.1.3 47.1 47.1 0 003.6 5.9.2.2 0 00.2.1 58.6 58.6 0 0017.7-9 .2.2 0 00.1-.2c1.4-15.1-2.4-28.3-10.1-40.6a.2.2 0 00-.1-.1zM23.7 37.3c-3.5 0-6.4-3.2-6.4-7.1 0-4 2.8-7.1 6.4-7.1 3.6 0 6.5 3.2 6.4 7.1 0 4-2.8 7.1-6.4 7.1zm23.6 0c-3.5 0-6.4-3.2-6.4-7.1 0-4 2.8-7.1 6.4-7.1 3.6 0 6.5 3.2 6.4 7.1 0 4-2.8 7.1-6.4 7.1z"/>
          </svg>
          Đăng nhập bằng Discord
        </button>
      </a>

      <div v-if="error" style="color: var(--error); margin-top: 16px; font-size: 13px; font-weight: 500; padding: 10px; background: rgba(255, 180, 171, 0.08); border-radius: var(--r-sm); border: 1.5px solid rgba(255, 180, 171, 0.2);">
        {{ error }}
      </div>
      
      <div v-if="!loginUrl && !error" style="margin-top: 20px; width: 100%;">
        <div class="skeleton" style="height: 48px; border-radius: 9999px;"></div>
      </div>

      <div style="margin-top: 28px; font-size: 11px; color: var(--outline);">
        🔒 Chỉ tài khoản Staff có quyền truy cập mới có thể đăng nhập dashboard.
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-btn {
  transition: all 0.3s var(--spring);
  box-shadow: 0 4px 15px rgba(88, 101, 242, 0.2);
}
.login-btn:hover {
  transform: translateY(-2px) scale(1.02);
  box-shadow: 0 8px 25px rgba(88, 101, 242, 0.45);
  background: #5865F2 !important;
  color: white !important;
}
.login-glow-border {
  position: absolute;
  inset: 0;
  border-radius: var(--r-xl);
  padding: 1px;
  background: linear-gradient(135deg, rgba(157, 123, 255, 0.5), transparent 60%);
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  pointer-events: none;
}
</style>
