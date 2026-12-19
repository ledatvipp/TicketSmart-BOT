<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useNotifications } from '../stores/notifications';
import { formatRelative } from '../utils/format';
import { typeMeta, categoryMeta } from '../utils/notificationMeta';

const store = useNotifications();
const router = useRouter();
const open = ref(false);
const root = ref(null);

function toggle() { open.value = !open.value; }
function close() { open.value = false; }

function onDocumentClick(event) {
  if (open.value && root.value && !root.value.contains(event.target)) close();
}
function onKeydown(event) {
  if (event.key === 'Escape' && open.value) close();
}

function openItem(item) {
  void store.markRead([item.id]);
}

function goToAll() {
  close();
  router.push('/notifications');
}

watch(open, (isOpen) => { if (isOpen && !store.loaded) void store.load().catch(() => {}); });

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div ref="root" class="notif-bell">
    <button
      class="topnav-btn"
      :title="store.unread ? `${store.unread} thông báo chưa đọc` : 'Thông báo'"
      :aria-expanded="open"
      aria-haspopup="true"
      aria-label="Thông báo"
      @click="toggle"
    >
      <span class="material-symbols-outlined symbol-md" :class="{ 'symbol-filled': store.unread > 0 }">notifications</span>
      <span v-if="store.unread" class="notif-count" aria-hidden="true">{{ store.unread > 99 ? '99+' : store.unread }}</span>
    </button>

    <Transition name="notif-pop">
      <div v-if="open" class="notif-panel" role="dialog" aria-label="Thông báo gần đây">
        <div class="notif-panel-head">
          <strong>Thông báo</strong>
          <button class="btn btn-ghost btn-sm" :disabled="!store.unread" @click="store.markAllRead()">
            Đánh dấu đã đọc
          </button>
        </div>

        <div class="notif-panel-body">
          <div v-if="store.loading && !store.items.length" class="notif-panel-empty">Đang tải…</div>
          <div v-else-if="!store.items.length" class="notif-panel-empty">
            <span class="material-symbols-outlined" aria-hidden="true">notifications_off</span>
            Chưa có thông báo nào
          </div>
          <template v-else>
            <button
              v-for="item in store.items"
              :key="item.id"
              class="notif-item"
              :class="[`tone-${typeMeta(item.type).tone}`, { unread: !item.read }]"
              @click="openItem(item)"
            >
              <span class="material-symbols-outlined notif-item-icon" aria-hidden="true">{{ typeMeta(item.type).icon }}</span>
              <span class="notif-item-text">
                <span class="notif-item-title">{{ item.title }}</span>
                <span class="notif-item-msg">{{ item.message }}</span>
                <span class="notif-item-meta">{{ categoryMeta(item.category).label }} · {{ formatRelative(item.createdAt) }}</span>
              </span>
              <span v-if="!item.read" class="notif-item-dot" aria-label="Chưa đọc"></span>
            </button>
          </template>
        </div>

        <button class="notif-panel-foot" @click="goToAll">Xem tất cả thông báo</button>
      </div>
    </Transition>
  </div>
</template>
