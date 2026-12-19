<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { NotificationsAPI } from '../api/endpoints';
import { useNotifications } from '../stores/notifications';
import { useToast } from '../stores/toast';
import { formatRelative, formatDateTime } from '../utils/format';
import { typeMeta, categoryMeta } from '../utils/notificationMeta';
import StButton from '../components/StButton.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';

const PAGE_SIZE = 30;
const FILTERS = [
  { key: 'all', label: 'Tất cả' },
  { key: 'unread', label: 'Chưa đọc' },
  { key: 'security', label: 'Bảo mật' },
  { key: 'system', label: 'Hệ thống' },
];

const store = useNotifications();
const toast = useToast();
const filter = ref('all');
const items = ref([]);
const total = ref(0);
const loading = ref(false);
const loadingMore = ref(false);

const hasMore = computed(() => items.value.length < total.value);

function queryFor(offset) {
  return {
    limit: PAGE_SIZE,
    offset,
    ...(filter.value === 'unread' ? { unreadOnly: true } : {}),
    ...(['security', 'system'].includes(filter.value) ? { category: filter.value } : {}),
  };
}

async function load() {
  loading.value = true;
  try {
    const data = await NotificationsAPI.list(queryFor(0));
    items.value = data.items;
    total.value = data.total;
    store.unread = data.unread;
  } catch {
    toast.error('Không tải được thông báo');
  } finally {
    loading.value = false;
  }
}

async function loadMore() {
  loadingMore.value = true;
  try {
    const data = await NotificationsAPI.list(queryFor(items.value.length));
    const known = new Set(items.value.map((item) => item.id));
    items.value.push(...data.items.filter((item) => !known.has(item.id)));
    total.value = data.total;
  } catch {
    toast.error('Không tải thêm được thông báo');
  } finally {
    loadingMore.value = false;
  }
}

async function markRead(item) {
  if (item.read) return;
  item.read = true;
  try {
    const result = await NotificationsAPI.markRead([item.id]);
    store.unread = result.unread;
    await store.load().catch(() => {});
  } catch {
    item.read = false;
    toast.error('Không thể đánh dấu đã đọc');
  }
}

async function markAll() {
  try {
    await store.markAllRead();
    await load();
    toast.success('Đã đánh dấu tất cả là đã đọc');
  } catch {
    toast.error('Không thể đánh dấu đã đọc');
  }
}

async function dismiss(item) {
  try {
    const result = await NotificationsAPI.dismiss(item.id);
    items.value = items.value.filter((entry) => entry.id !== item.id);
    total.value = Math.max(0, total.value - 1);
    store.unread = result.unread;
    await store.load().catch(() => {});
  } catch {
    toast.error('Không thể ẩn thông báo');
  }
}

// Thông báo realtime từ store: chèn vào danh sách nếu hợp với bộ lọc hiện tại.
watch(() => store.items[0]?.id, () => {
  const latest = store.items[0];
  if (!latest || items.value.some((item) => item.id === latest.id)) return;
  const matches = filter.value === 'all'
    || (filter.value === 'unread' && !latest.read)
    || filter.value === latest.category;
  if (matches) { items.value.unshift({ ...latest }); total.value += 1; }
});

watch(filter, load);
onMounted(load);
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Hộp thông báo</h1>
        <p class="page-sub">
          {{ store.unread ? `${store.unread} thông báo chưa đọc` : 'Bạn đã đọc hết thông báo' }} · cập nhật realtime
        </p>
      </div>
      <StButton variant="ghost" :disabled="!store.unread" @click="markAll">
        <span class="material-symbols-outlined symbol-sm">done_all</span> Đánh dấu tất cả đã đọc
      </StButton>
    </div>

    <div class="filters" role="tablist" aria-label="Lọc thông báo">
      <button
        v-for="option in FILTERS"
        :key="option.key"
        class="chip"
        :class="{ active: filter === option.key }"
        role="tab"
        :aria-selected="filter === option.key"
        @click="filter = option.key"
      >{{ option.label }}</button>
    </div>

    <div class="card ops-list-card">
      <SkeletonBlock v-if="loading" :lines="5" :height="48" :gap="12" />
      <EmptyState
        v-else-if="!items.length"
        icon="notifications_off"
        title="Không có thông báo"
        :description="filter === 'unread' ? 'Bạn không còn thông báo chưa đọc.' : 'Khi có cảnh báo hệ thống hoặc bảo mật, chúng sẽ xuất hiện ở đây.'"
      />
      <ul v-else class="ops-list">
        <li
          v-for="item in items"
          :key="item.id"
          class="ops-list-item notif-row"
          :class="[`tone-${typeMeta(item.type).tone}`, { unread: !item.read }]"
        >
          <span class="material-symbols-outlined notif-item-icon" aria-hidden="true">{{ typeMeta(item.type).icon }}</span>
          <div class="flex-1">
            <div class="notif-row-title">
              {{ item.title }}
              <span v-if="!item.read" class="badge badge-brand">Mới</span>
            </div>
            <div class="notif-row-msg">{{ item.message }}</div>
            <div class="notif-item-meta">
              <span class="material-symbols-outlined symbol-sm" aria-hidden="true">{{ categoryMeta(item.category).icon }}</span>
              {{ categoryMeta(item.category).label }} ·
              <time :datetime="item.createdAt" :title="formatDateTime(item.createdAt)">{{ formatRelative(item.createdAt) }}</time>
            </div>
          </div>
          <div class="ops-row-actions">
            <button v-if="!item.read" class="btn btn-ghost btn-sm" title="Đánh dấu đã đọc" @click="markRead(item)">
              <span class="material-symbols-outlined symbol-sm">check</span>
            </button>
            <button class="btn btn-ghost btn-sm" title="Ẩn thông báo" @click="dismiss(item)">
              <span class="material-symbols-outlined symbol-sm">close</span>
            </button>
          </div>
        </li>
      </ul>

      <div v-if="hasMore && !loading" class="ops-load-more">
        <StButton variant="ghost" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? 'Đang tải…' : `Tải thêm (${total - items.length})` }}
        </StButton>
      </div>
    </div>
  </section>
</template>
