<script setup>
import { onMounted, ref } from 'vue';
import { useAuth } from '../stores/auth';
import { socketState } from '../socket';
import NotificationBell from './NotificationBell.vue';

const auth = useAuth();
const emit = defineEmits(['toggle-sidebar']);
const theme = ref('dark');

function applyTheme(nextTheme) {
  theme.value = nextTheme;
  document.documentElement.dataset.theme = nextTheme;
  localStorage.setItem('ticket-theme', nextTheme);
}

function toggleTheme() {
  applyTheme(theme.value === 'dark' ? 'light' : 'dark');
}

function openPalette() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
}

onMounted(() => {
  const saved = localStorage.getItem('ticket-theme');
  const preferred = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  applyTheme(saved || preferred);
});
</script>

<template>
  <header class="topnav">
    <div class="topnav-brand">
      <button class="topnav-btn topnav-menu" title="Menu" @click="emit('toggle-sidebar')">
        <span class="material-symbols-outlined symbol-md">menu</span>
      </button>
      <span class="topnav-mark" aria-hidden="true">T</span>
      <span class="topnav-logo">Ticket Hub</span>
      <span class="topnav-beta">PRO</span>
    </div>

    <div class="topnav-actions">
      <!-- Sleek Command Palette Search Pill -->
      <button type="button" class="topnav-search-pill" title="Tìm kiếm nhanh (Ctrl+K)" @click="openPalette">
        <span class="material-symbols-outlined symbol-sm">search</span>
        <span class="topnav-search-text">Tìm trang, lệnh…</span>
        <kbd>Ctrl K</kbd>
      </button>

      <!-- Realtime status -->
      <div class="topnav-status-pill" :title="socketState.connected ? 'Đã kết nối Realtime Socket' : 'Mất kết nối Socket'">
        <span :style="{
          width: '7px', height: '7px', borderRadius: '50%',
          background: socketState.connected ? 'var(--success-2)' : 'var(--error)',
          boxShadow: socketState.connected ? '0 0 8px var(--success-2)' : '0 0 8px var(--error)',
          transition: 'all 200ms ease',
        }"></span>
        <span>{{ socketState.connected ? 'Live' : 'Offline' }}</span>
      </div>

      <button class="topnav-btn" :title="theme === 'dark' ? 'Chế độ sáng' : 'Chế độ tối'" @click="toggleTheme">
        <span class="material-symbols-outlined symbol-md">{{ theme === 'dark' ? 'light_mode' : 'dark_mode' }}</span>
      </button>

      <NotificationBell />

      <!-- Avatar -->
      <RouterLink to="/account" class="topnav-avatar" :title="`${auth.user?.username || ''} — Tài khoản`">
        <img v-if="auth.user?.avatar" :src="auth.user.avatar" alt="" />
        <div v-else style="width: 100%; height: 100%; display: grid; place-items: center; background: var(--primary-container); color: var(--on-primary); font-weight: 600; font-size: 13px;">
          {{ (auth.user?.username || '?')[0].toUpperCase() }}
        </div>
      </RouterLink>
    </div>
  </header>
</template>
