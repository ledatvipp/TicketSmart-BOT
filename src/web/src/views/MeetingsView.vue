<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { MeetingsAPI } from '../api/endpoints';
import { on } from '../socket';
import { useAuth } from '../stores/auth';
import { useToast } from '../stores/toast';
import { errorMessage, useDebouncedFn, useRequestGuard } from '../composables/useAsync';
import { formatCurrencyVnd, formatNumber } from '../utils/format';
import { MEETING_STATUS_FILTERS, dayBoundIso } from '../utils/meetingMeta';
import StButton from '../components/StButton.vue';
import Tabs from '../components/Tabs.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';
import PaginationBar from '../components/PaginationBar.vue';
import MeetingCard from '../components/meetings/MeetingCard.vue';
import MeetingDetailModal from '../components/meetings/MeetingDetailModal.vue';
import MeetingFormModal from '../components/meetings/MeetingFormModal.vue';
import PenaltyStats from '../components/meetings/PenaltyStats.vue';

const PAGE_SIZE = 12;
const TABS = [
  { value: 'list', label: 'Danh sách', icon: 'event' },
  { value: 'penalties', label: 'Thống kê phạt', icon: 'payments' },
];

const auth = useAuth();
const toast = useToast();
const listGuard = useRequestGuard();
const summaryGuard = useRequestGuard();

const tab = ref('list');
const filters = reactive({ status: 'ALL', from: '', to: '' });
const page = ref(1);
const items = ref([]);
const pagination = ref({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 });
const loading = ref(true);
const error = ref('');
const summary = ref(null);
const summaryLoading = ref(true);

const detailOpen = ref(false);
const detailId = ref('');
const formOpen = ref(false);
const formMeeting = ref(null);
const returnToDetail = ref(false);
const realtimeTick = ref(0);

const rangeInvalid = computed(() => !!filters.from && !!filters.to && filters.from > filters.to);
const hasFilters = computed(() => filters.status !== 'ALL' || !!filters.from || !!filters.to);

async function loadList({ silent = false } = {}) {
  if (rangeInvalid.value) { loading.value = false; return; }
  const token = listGuard.next();
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const result = await MeetingsAPI.list({
      status: filters.status,
      from: dayBoundIso(filters.from),
      to: dayBoundIso(filters.to, true),
      page: page.value,
      limit: PAGE_SIZE,
    });
    if (!listGuard.isCurrent(token)) return;
    // Trang hiện tại vượt tổng số trang (vd. vừa xóa mục cuối) → lùi về trang cuối.
    if (!result.items.length && page.value > 1 && result.pagination.totalPages < page.value) {
      page.value = result.pagination.totalPages;
      return;
    }
    items.value = result.items;
    pagination.value = result.pagination;
  } catch (err) {
    if (listGuard.isCurrent(token)) error.value = errorMessage(err, 'Không tải được danh sách cuộc họp');
  } finally {
    if (listGuard.isCurrent(token)) loading.value = false;
  }
}

// Thẻ thống kê lấy từ các truy vấn nhẹ (limit=1) độc lập với bộ lọc danh sách.
async function loadSummary() {
  const token = summaryGuard.next();
  const now = new Date();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  const total = (params) => MeetingsAPI.list({ ...params, limit: 1 }).then((r) => r.pagination.total);
  const results = await Promise.allSettled([
    total({ status: 'SCHEDULED', from: now.toISOString() }),
    total({ status: 'NOTIFIED', from: now.toISOString() }),
    total({ status: 'ALL', from: dayStart.toISOString(), to: dayEnd.toISOString() }),
    total({ status: 'COMPLETED' }),
    MeetingsAPI.penaltyStats({ year: now.getFullYear(), month: now.getMonth() + 1 }).then((r) => r.totalPenalty),
  ]);
  if (!summaryGuard.isCurrent(token)) return;
  const [scheduled, reminded, today, completed, penalty] = results.map((r) => (r.status === 'fulfilled' ? r.value : null));
  summary.value = {
    upcoming: scheduled === null || reminded === null ? null : scheduled + reminded,
    today,
    completed,
    penalty,
  };
  summaryLoading.value = false;
}

function refreshAll({ silent = false } = {}) {
  void loadList({ silent });
  void loadSummary();
  realtimeTick.value += 1;
}

function resetFilters() {
  Object.assign(filters, { status: 'ALL', from: '', to: '' });
}

function openDetail(meeting) {
  detailId.value = meeting.id;
  detailOpen.value = true;
}
function openCreate() {
  formMeeting.value = null;
  returnToDetail.value = false;
  formOpen.value = true;
}
function openEdit(meeting) {
  formMeeting.value = meeting;
  returnToDetail.value = true;
  detailOpen.value = false;
  formOpen.value = true;
}
function onFormSaved() {
  refreshAll();
}
function onDeleted(id) {
  detailOpen.value = false;
  if (id === detailId.value) detailId.value = '';
  refreshAll();
}

// Đóng form (lưu hoặc hủy) → quay lại modal chi tiết nếu mở từ đó.
watch(formOpen, (open) => {
  if (!open && returnToDetail.value && detailId.value) detailOpen.value = true;
  if (!open) returnToDetail.value = false;
});

watch(() => [filters.status, filters.from, filters.to], () => {
  if (page.value !== 1) page.value = 1;
  else void loadList();
});
watch(page, () => loadList());

// Gộp nhiều sự kiện realtime liên tiếp thành một lần tải lại.
const scheduleRefresh = useDebouncedFn(() => refreshAll({ silent: true }), 500);
const unbinds = [];
onMounted(() => {
  void loadList();
  void loadSummary();
  for (const event of ['meeting:created', 'meeting:updated', 'meeting:attendee_updated', 'meeting:transcript_segment']) {
    unbinds.push(on(event, scheduleRefresh));
  }
  unbinds.push(on('meeting:deleted', (payload) => {
    if (detailOpen.value && payload?.id === detailId.value) {
      detailOpen.value = false;
      toast.info('Cuộc họp đang xem đã bị xóa');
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
        <h1 class="page-title">Cuộc họp</h1>
        <p class="page-sub">Lịch họp, điểm danh và tiền phạt vắng mặt · cập nhật realtime</p>
      </div>
      <div class="flex gap-2">
        <StButton variant="ghost" @click="refreshAll()">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">refresh</span> Làm mới
        </StButton>
        <StButton v-if="auth.isAdmin" variant="primary" @click="openCreate">
          <span class="material-symbols-outlined symbol-sm" aria-hidden="true">add</span> Tạo cuộc họp
        </StButton>
      </div>
    </div>

    <Tabs v-model="tab" :tabs="TABS" class="ops-tabs" />

    <template v-if="tab === 'list'">
      <div class="stat-grid">
        <StatCard label="Sắp tới" icon="upcoming" :loading="summaryLoading" :value="summary?.upcoming == null ? '—' : formatNumber(summary.upcoming)" sub="Đã lên lịch / đã nhắc" />
        <StatCard label="Hôm nay" icon="today" :loading="summaryLoading" :tone="summary?.today ? 'warn' : 'neutral'" :value="summary?.today == null ? '—' : formatNumber(summary.today)" sub="Cuộc họp trong ngày" />
        <StatCard label="Đã hoàn thành" icon="task_alt" :loading="summaryLoading" tone="ok" :value="summary?.completed == null ? '—' : formatNumber(summary.completed)" />
        <StatCard label="Tổng phạt tháng này" icon="payments" :loading="summaryLoading" :tone="summary?.penalty ? 'danger' : 'ok'" :value="summary?.penalty == null ? '—' : formatCurrencyVnd(summary.penalty)" />
      </div>

      <div class="filters mt-filters">
        <select v-model="filters.status" aria-label="Lọc theo trạng thái">
          <option v-for="opt in MEETING_STATUS_FILTERS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <input v-model="filters.from" type="date" aria-label="Từ ngày" :max="filters.to || undefined" />
        <input v-model="filters.to" type="date" aria-label="Đến ngày" :min="filters.from || undefined" />
        <StButton v-if="hasFilters" variant="ghost" size="sm" @click="resetFilters">Xóa bộ lọc</StButton>
      </div>
      <p v-if="rangeInvalid" class="mt-range-error" role="alert">Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.</p>

      <div v-if="error" class="card ops-alert tone-danger" role="alert">
        <span class="material-symbols-outlined" aria-hidden="true">error</span>
        <span class="flex-1">{{ error }}</span>
        <StButton size="sm" @click="loadList()">Thử lại</StButton>
      </div>

      <div v-if="loading" class="mt-grid" aria-busy="true">
        <div v-for="n in 6" :key="n" class="card"><SkeletonBlock :lines="4" :height="16" :gap="12" /></div>
      </div>
      <div v-else-if="!error && !items.length" class="card">
        <EmptyState
          icon="groups"
          :title="hasFilters ? 'Không có cuộc họp phù hợp' : 'Chưa có cuộc họp nào'"
          :description="hasFilters ? 'Thử đổi hoặc xóa bộ lọc.' : auth.isAdmin ? 'Tạo cuộc họp đầu tiên để bot nhắc và điểm danh.' : 'Khi có lịch họp, chúng sẽ hiển thị ở đây.'"
        >
          <StButton v-if="hasFilters" variant="ghost" @click="resetFilters">Xóa bộ lọc</StButton>
          <StButton v-else-if="auth.isAdmin" variant="primary" @click="openCreate">Tạo cuộc họp</StButton>
        </EmptyState>
      </div>
      <div v-else class="mt-grid">
        <MeetingCard v-for="meeting in items" :key="meeting.id" :meeting="meeting" @open="openDetail" />
      </div>

      <PaginationBar v-model:page="page" :total-pages="pagination.totalPages" :total="pagination.total" :disabled="loading" />
    </template>

    <PenaltyStats v-else :refresh-tick="realtimeTick" />

    <MeetingDetailModal
      v-model="detailOpen"
      :meeting-id="detailId"
      :refresh-tick="realtimeTick"
      @edit="openEdit"
      @deleted="onDeleted"
      @changed="refreshAll({ silent: true })"
    />
    <MeetingFormModal v-model="formOpen" :meeting="formMeeting" @saved="onFormSaved" />
  </section>
</template>

<style scoped>
.mt-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.mt-filters { margin-bottom: 0; align-items: center; }
.mt-range-error { margin: -8px 0 0; color: var(--error); font-size: 12px; }
</style>
