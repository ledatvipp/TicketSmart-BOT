<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ChangelogsAPI } from '../api/endpoints';
import { on } from '../socket';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import { errorMessage, useDebouncedFn, useRequestGuard } from '../composables/useAsync';
import { CATEGORY_FILTERS, STATUS_FILTERS } from '../utils/changelogMeta';
import StButton from '../components/StButton.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';
import PaginationBar from '../components/PaginationBar.vue';
import ChangelogCard from '../components/changelogs/ChangelogCard.vue';
import ChangelogDetailModal from '../components/changelogs/ChangelogDetailModal.vue';
import ChangelogFormModal from '../components/changelogs/ChangelogFormModal.vue';
import ChangelogSchedulePanel from '../components/changelogs/ChangelogSchedulePanel.vue';
import BroadcastChangelogStudio from '../components/changelogs/BroadcastChangelogStudio.vue';

const PAGE_SIZE = 10;

const auth = useAuth();
const toast = useToast();
const guard = useRequestGuard();

// Người xem thường chỉ cần các bản đã xuất bản; admin thấy tất cả.
const filters = reactive({ search: '', category: 'ALL', status: auth.isAdmin ? 'ALL' : 'PUBLISHED' });
const searchInput = ref('');
const page = ref(1);
const items = ref([]);
const pagination = ref({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 });
const loading = ref(true);
const error = ref('');
const busyId = ref('');

const detailOpen = ref(false);
const selectedId = ref('');
const snapshot = ref(null);
const formOpen = ref(false);
const formChangelog = ref(null);
const returnToDetail = ref(false);

// Mục đang xem: lấy bản mới nhất trong danh sách; nếu bị lọc khỏi trang thì dùng bản chụp gần nhất.
const selected = computed(() => items.value.find((item) => item.id === selectedId.value) || snapshot.value);
const hasFilters = computed(() => !!filters.search || filters.category !== 'ALL' || filters.status !== (auth.isAdmin ? 'ALL' : 'PUBLISHED'));

async function load({ silent = false } = {}) {
  const token = guard.next();
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const result = await ChangelogsAPI.list({
      search: filters.search.trim() || undefined,
      category: filters.category,
      status: filters.status,
      page: page.value,
      limit: PAGE_SIZE,
    });
    if (!guard.isCurrent(token)) return;
    if (!result.items.length && page.value > 1 && result.pagination.totalPages < page.value) {
      page.value = result.pagination.totalPages;
      return;
    }
    items.value = result.items;
    pagination.value = result.pagination;
  } catch (err) {
    if (guard.isCurrent(token)) error.value = errorMessage(err, 'Không tải được nhật ký cập nhật');
  } finally {
    if (guard.isCurrent(token)) loading.value = false;
  }
}

function upsertLocal(item) {
  if (!item?.id) return;
  const index = items.value.findIndex((entry) => entry.id === item.id);
  if (index >= 0) items.value.splice(index, 1, item);
  if (item.id === selectedId.value) snapshot.value = item;
}

function openDetail(item) {
  selectedId.value = item.id;
  snapshot.value = item;
  detailOpen.value = true;
}
function openCreate() {
  formChangelog.value = null;
  returnToDetail.value = false;
  formOpen.value = true;
}
function openEdit(item) {
  formChangelog.value = item;
  returnToDetail.value = detailOpen.value;
  detailOpen.value = false;
  formOpen.value = true;
}
function onSaved(item) {
  upsertLocal(item);
  void load({ silent: true });
}

async function runAction(item, task, successMessage, failMessage) {
  busyId.value = item.id;
  try {
    const updated = await task();
    toast.success(successMessage);
    upsertLocal(updated);
    void load({ silent: true });
  } catch (err) {
    toast.error(errorMessage(err, failMessage));
  } finally {
    busyId.value = '';
  }
}

const publish = (item) => runAction(item, () => ChangelogsAPI.publish(item.id), `Đã xuất bản v${item.version}`, 'Không thể xuất bản');
const archive = (item) => runAction(item, () => ChangelogsAPI.update(item.id, { status: 'ARCHIVED' }), `Đã lưu trữ v${item.version}`, 'Không thể lưu trữ');

async function remove(item) {
  if (!confirm(`Xóa changelog v${item.version} — "${item.title}"? Hành động này không thể hoàn tác.`)) return;
  busyId.value = item.id;
  try {
    await ChangelogsAPI.remove(item.id);
    toast.success('Đã xóa changelog');
    if (item.id === selectedId.value) { detailOpen.value = false; selectedId.value = ''; snapshot.value = null; }
    items.value = items.value.filter((entry) => entry.id !== item.id);
    void load({ silent: true });
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể xóa changelog'));
  } finally {
    busyId.value = '';
  }
}

function resetFilters() {
  searchInput.value = '';
  applySearch.cancel();
  Object.assign(filters, { search: '', category: 'ALL', status: auth.isAdmin ? 'ALL' : 'PUBLISHED' });
}

const applySearch = useDebouncedFn((value) => { filters.search = value.trim(); }, 350);
watch(searchInput, (value) => applySearch(value));

watch(formOpen, (open) => {
  if (!open && returnToDetail.value && selectedId.value) detailOpen.value = true;
  if (!open) returnToDetail.value = false;
});

watch(() => [filters.search, filters.category, filters.status], () => {
  if (page.value !== 1) page.value = 1;
  else void load();
});
watch(page, () => load());

const scheduleRefresh = useDebouncedFn(() => load({ silent: true }), 500);
const unbinds = [];
onMounted(() => {
  void load();
  for (const event of ['changelog:created', 'changelog:updated', 'changelog:published']) {
    unbinds.push(on(event, scheduleRefresh));
  }
  unbinds.push(on('changelog:deleted', (payload) => {
    if (detailOpen.value && payload?.id === selectedId.value) {
      detailOpen.value = false;
      toast.info('Changelog đang xem đã bị xóa');
    }
    scheduleRefresh();
  }));
});
onBeforeUnmount(() => unbinds.forEach((off) => off()));
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Nhật ký cập nhật</h1>
        <p class="page-sub">Lịch sử phiên bản và thay đổi của hệ thống · cập nhật realtime</p>
      </div>
      <div class="flex gap-2">
        <StButton variant="ghost" @click="load()">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">refresh</span> Làm mới
        </StButton>
        <StButton v-if="auth.isAdmin" variant="primary" @click="openCreate">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">add</span> Tạo changelog
        </StButton>
      </div>
    </div>

    <ChangelogSchedulePanel v-if="auth.isAdmin" />
    <BroadcastChangelogStudio v-if="auth.isAdmin" :items="items" @broadcasted="load()" />

    <div class="filters cl-filters">
      <input v-model="searchInput" type="search" placeholder="Tìm theo tiêu đề, nội dung, phiên bản…" aria-label="Tìm kiếm changelog" class="cl-search" />
      <select v-model="filters.status" aria-label="Lọc theo trạng thái">
        <option v-for="opt in STATUS_FILTERS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
    </div>
    <div class="cl-chips" role="group" aria-label="Lọc theo danh mục">
      <button
        v-for="opt in CATEGORY_FILTERS"
        :key="opt.value"
        class="chip"
        :class="{ active: filters.category === opt.value }"
        :aria-pressed="filters.category === opt.value"
        @click="filters.category = opt.value"
      >{{ opt.label }}</button>
    </div>

    <div v-if="error" class="card ops-alert tone-danger" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span class="flex-1">{{ error }}</span>
      <StButton size="sm" @click="load()">Thử lại</StButton>
    </div>

    <div v-if="loading" class="cl-skeletons" aria-busy="true">
      <div v-for="n in 4" :key="n" class="card"><SkeletonBlock :lines="3" :height="16" :gap="12" /></div>
    </div>
    <div v-else-if="!error && !items.length" class="card">
      <EmptyState
        icon="new_releases"
        :title="hasFilters ? 'Không có changelog phù hợp' : 'Chưa có changelog nào'"
        :description="hasFilters ? 'Thử đổi từ khóa hoặc bộ lọc.' : auth.isAdmin ? 'Tạo bản ghi đầu tiên để thông báo thay đổi.' : 'Các bản cập nhật sẽ hiển thị ở đây.'"
      >
        <StButton v-if="hasFilters" variant="ghost" @click="resetFilters">Xóa bộ lọc</StButton>
        <StButton v-else-if="auth.isAdmin" variant="primary" @click="openCreate">Tạo changelog</StButton>
      </EmptyState>
    </div>
    <ul v-else class="cl-timeline">
      <ChangelogCard
        v-for="item in items"
        :key="item.id"
        :changelog="item"
        :can-edit="auth.isAdmin"
        :busy="busyId === item.id"
        @open="openDetail"
        @edit="openEdit"
        @publish="publish"
        @archive="archive"
        @remove="remove"
      />
    </ul>

    <PaginationBar v-model:page="page" :total-pages="pagination.totalPages" :total="pagination.total" :disabled="loading" />

    <ChangelogDetailModal
      v-model="detailOpen"
      :changelog="selected"
      :can-edit="auth.isAdmin"
      :busy="!!busyId"
      @edit="openEdit"
      @publish="publish"
      @archive="archive"
      @remove="remove"
    />
    <ChangelogFormModal v-model="formOpen" :changelog="formChangelog" @saved="onSaved" @refined="upsertLocal" />
  </section>
</template>

<style scoped>
.cl-filters { margin-bottom: 0; }
.cl-search { flex: 1; min-width: 220px; }
.cl-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: -6px; }
.cl-timeline { list-style: none; margin: 0; padding: 0; display: grid; gap: 16px; }
.cl-skeletons { display: grid; gap: 14px; }
</style>
