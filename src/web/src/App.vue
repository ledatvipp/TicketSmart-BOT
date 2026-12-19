<script setup>
import { computed, onBeforeUnmount, onErrorCaptured, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAuth } from './stores/auth';
import { useNotifications } from './stores/notifications';
import { connectSocket } from './socket';
import TopNav from './components/TopNav.vue';
import Sidebar from './components/Sidebar.vue';
import Toasts from './components/Toasts.vue';
import CommandPalette from './components/CommandPalette.vue';

const auth = useAuth();
const notifications = useNotifications();
const route = useRoute();
const mobileNavOpen = ref(false);
const online = ref(typeof navigator === 'undefined' ? true : navigator.onLine);
const renderError = ref(null);

const showShell = computed(() => auth.isAuthenticated && !route.meta.public);

const setOnline = () => { online.value = true; };
const setOffline = () => { online.value = false; };

onMounted(async () => {
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOffline);
  if (auth.token) {
    await auth.fetchMe();
    if (auth.isAuthenticated) connectSocket(auth.token);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('online', setOnline);
  window.removeEventListener('offline', setOffline);
});

// Thông báo chỉ hoạt động khi đã đăng nhập; đăng xuất thì dừng và xoá dữ liệu cũ.
watch(() => auth.isAuthenticated, (authenticated) => {
  if (authenticated) notifications.start();
  else notifications.stop();
}, { immediate: true });

watch(() => route.fullPath, () => {
  mobileNavOpen.value = false;
  renderError.value = null;
});

// Một view lỗi không được làm trắng cả ứng dụng: hiện thông báo và cho phép tải lại.
onErrorCaptured((error) => {
  console.error('[UI ERROR]', error);
  renderError.value = error;
  return false;
});
</script>

<template>
  <a v-if="showShell" href="#main-content" class="skip-link">Bỏ qua điều hướng</a>
  <div v-if="!online" class="offline-banner" role="status">
    <span class="material-symbols-outlined symbol-sm" aria-hidden="true">wifi_off</span>
    Mất kết nối mạng — dữ liệu có thể chưa cập nhật.
  </div>

  <div v-if="showShell" class="app-shell">
    <TopNav @toggle-sidebar="mobileNavOpen = !mobileNavOpen" />
    <Sidebar :open="mobileNavOpen" @close="mobileNavOpen = false" />
    <main id="main-content" class="main" tabindex="-1">
      <section v-if="renderError" class="card render-error" role="alert">
        <span class="material-symbols-outlined render-error-icon" aria-hidden="true">bug_report</span>
        <strong>Trang gặp lỗi khi hiển thị</strong>
        <p class="muted">Các trang khác vẫn hoạt động bình thường. Hãy thử tải lại, nếu lỗi lặp lại hãy báo cho quản trị viên.</p>
        <button class="btn btn-primary" @click="renderError = null">Thử lại</button>
      </section>
      <RouterView v-else />
    </main>
  </div>

  <RouterView v-else />

  <Toasts />
  <CommandPalette v-if="showShell" />
</template>
