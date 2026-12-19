<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { AuditAPI } from '../api/endpoints';
import { on } from '../socket';
import StButton from '../components/StButton.vue';
import Modal from '../components/Modal.vue';
import PaginationBar from '../components/PaginationBar.vue';

const items = ref([]);
const total = ref(0);
const page = ref(1);
const limit = ref(50);
const totalPages = ref(1);
const loading = ref(false);
const newLogsPending = ref(0);
const unbinds = [];

// Filters
const filter = ref({
  search: '',
  category: '',
  action: '',
  actorKind: '',
  actorId: '',
  startDate: '',
  endDate: '',
});

const activeQuickChip = ref('all');

// Inspector state
const inspectOpen = ref(false);
const inspectEntry = ref(null);
const copySuccess = ref(false);

const CATEGORIES = [
  { id: '', label: 'Tất cả danh mục' },
  { id: 'ticket', label: '🎫 Vé (Ticket)' },
  { id: 'staff', label: '👤 Nhân sự (Staff)' },
  { id: 'config', label: '⚙️ Cấu hình (Config)' },
  { id: 'option', label: '📂 Danh mục vé (Option)' },
  { id: 'cluster', label: '🏢 Cụm máy chủ (Cluster)' },
  { id: 'smartlearn', label: '🧠 Học máy AI (SmartLearn)' },
  { id: 'moderation', label: '🛡️ Kiểm duyệt (Moderation)' },
  { id: 'canned', label: '💬 Canned Response' },
  { id: 'auth', label: '🔑 Xác thực (Auth)' },
  { id: 'meeting', label: '📅 Cuộc họp (Meeting)' },
  { id: 'changelog', label: '📢 Changelog' },
  { id: 'backup', label: '💾 Sao lưu (Backup)' },
];

const KNOWN_ACTIONS = [
  'ticket.create', 'ticket.claim', 'ticket.close', 'ticket.note', 'ticket.internal_message',
  'ticket.priority', 'ticket.tags', 'ticket.move', 'ticket.reopen', 'ticket.transfer', 'ticket.assign',
  'staff.add', 'staff.remove', 'staff.role', 'staff.permissions', 'staff.options',
  'config.update', 'config.reset',
  'option.create', 'option.update', 'option.delete', 'option.toggle',
  'cluster.create', 'cluster.update', 'cluster.delete',
  'smartlearn.candidate_create', 'smartlearn.review', 'smartlearn.promote',
  'moderation.flag', 'moderation.review',
  'canned.create', 'canned.update', 'canned.delete',
  'auth.login', 'auth.logout',
  'meeting.create', 'meeting.update', 'meeting.delete', 'meeting.finalize',
  'changelog.create', 'changelog.publish',
];

const availableActions = computed(() => {
  if (!filter.value.category) return KNOWN_ACTIONS;
  return KNOWN_ACTIONS.filter((a) => a.startsWith(filter.value.category + '.'));
});

function padZero(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatDateInput(d) {
  return `${d.getFullYear()}-${padZero(d.getMonth() + 1)}-${padZero(d.getDate())}`;
}

function applyQuickChip(chip) {
  activeQuickChip.value = chip;
  page.value = 1;

  if (chip === 'all') {
    filter.value.startDate = '';
    filter.value.endDate = '';
    filter.value.category = '';
    filter.value.action = '';
    filter.value.actorKind = '';
    filter.value.actorId = '';
    filter.value.search = '';
  } else if (chip === 'today') {
    const today = formatDateInput(new Date());
    filter.value.startDate = today;
    filter.value.endDate = today;
    filter.value.category = '';
    filter.value.actorKind = '';
  } else if (chip === '7days') {
    const end = new Date();
    const start = new Date(Date.now() - 7 * 86400_000);
    filter.value.startDate = formatDateInput(start);
    filter.value.endDate = formatDateInput(end);
    filter.value.category = '';
    filter.value.actorKind = '';
  } else if (chip === '30days') {
    const end = new Date();
    const start = new Date(Date.now() - 30 * 86400_000);
    filter.value.startDate = formatDateInput(start);
    filter.value.endDate = formatDateInput(end);
    filter.value.category = '';
    filter.value.actorKind = '';
  } else if (chip === 'ticket') {
    filter.value.category = 'ticket';
    filter.value.action = '';
  } else if (chip === 'staff') {
    filter.value.category = 'staff';
    filter.value.action = '';
  } else if (chip === 'config') {
    filter.value.category = 'config';
    filter.value.action = '';
  } else if (chip === 'ai') {
    filter.value.actorKind = 'ai';
  }

  load();
}

let debounceTimer = null;
function onSearchInput() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    page.value = 1;
    load();
  }, 300);
}

function resetFilters() {
  filter.value = {
    search: '',
    category: '',
    action: '',
    actorKind: '',
    actorId: '',
    startDate: '',
    endDate: '',
  };
  activeQuickChip.value = 'all';
  page.value = 1;
  load();
}

async function load() {
  loading.value = true;
  try {
    const params = {
      page: page.value,
      limit: limit.value,
    };
    if (filter.value.search) params.search = filter.value.search.trim();
    if (filter.value.category) params.category = filter.value.category;
    if (filter.value.action) params.action = filter.value.action;
    if (filter.value.actorKind) params.actorKind = filter.value.actorKind;
    if (filter.value.actorId) params.actorId = filter.value.actorId.trim();
    if (filter.value.startDate) params.startDate = filter.value.startDate;
    if (filter.value.endDate) params.endDate = filter.value.endDate;

    const res = await AuditAPI.list(params);
    items.value = res.items || [];
    total.value = res.total || 0;
    totalPages.value = res.totalPages || Math.ceil(total.value / limit.value) || 1;
    newLogsPending.value = 0;
  } finally {
    loading.value = false;
  }
}

function onPageChange(newPage) {
  page.value = newPage;
  load();
}

function onLimitChange() {
  page.value = 1;
  load();
}

function onCategoryChange() {
  filter.value.action = '';
  page.value = 1;
  load();
}

function onFilterChange() {
  page.value = 1;
  load();
}

function formatTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('vi-VN');
  } catch {
    return String(iso);
  }
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (diffMs < 60_000) return 'Vừa xong';
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} giờ trước`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} ngày trước`;
}

function categoryBadgeClass(action) {
  if (!action) return 'badge-gray';
  const cat = action.split('.')[0];
  switch (cat) {
    case 'ticket': return 'badge-brand';
    case 'staff': return 'badge-purple';
    case 'config': return 'badge-yellow';
    case 'smartlearn': return 'badge-cyan';
    case 'moderation': return 'badge-red';
    case 'canned': return 'badge-blue';
    case 'meeting': return 'badge-green';
    default: return 'badge-gray';
  }
}

function actorKindLabel(kind) {
  switch (kind) {
    case 'bot': return '🤖 Bot';
    case 'system': return '⚙️ System';
    case 'ai': return '🧠 AI';
    default: return '👤 User';
  }
}

async function openInspect(entry) {
  inspectEntry.value = entry;
  inspectOpen.value = true;
  copySuccess.value = false;

  // Try fetching fresh details with ticket include if ID is available
  try {
    const full = await AuditAPI.getById(entry.id);
    if (full) {
      inspectEntry.value = full;
    }
  } catch {
    // Keep cached entry
  }
}

const formattedMetadata = computed(() => {
  if (!inspectEntry.value?.metadata) return '{}';
  try {
    return JSON.stringify(inspectEntry.value.metadata, null, 2);
  } catch {
    return String(inspectEntry.value.metadata);
  }
});

const metadataAttributes = computed(() => {
  if (!inspectEntry.value?.metadata || typeof inspectEntry.value.metadata !== 'object') return [];
  const entries = [];
  for (const [key, val] of Object.entries(inspectEntry.value.metadata)) {
    if (typeof val !== 'object' || val === null) {
      entries.push({ key, value: String(val) });
    }
  }
  return entries;
});

const diffData = computed(() => {
  if (!inspectEntry.value?.metadata || typeof inspectEntry.value.metadata !== 'object') return null;
  const meta = inspectEntry.value.metadata;
  if (meta.before !== undefined || meta.after !== undefined) {
    return {
      before: meta.before,
      after: meta.after,
    };
  }
  if (meta.changes && typeof meta.changes === 'object') {
    return {
      changes: meta.changes,
    };
  }
  return null;
});

async function copyJson() {
  try {
    await navigator.clipboard.writeText(formattedMetadata.value);
    copySuccess.value = true;
    setTimeout(() => { copySuccess.value = false; }, 2000);
  } catch {
    // Fallback if clipboard API restricted
  }
}

function filterByActor(actorId) {
  if (!actorId) return;
  filter.value.actorId = actorId;
  inspectOpen.value = false;
  page.value = 1;
  load();
}

function filterByAction(act) {
  if (!act) return;
  filter.value.action = act;
  inspectOpen.value = false;
  page.value = 1;
  load();
}

function filterByTicket(tId) {
  if (!tId) return;
  filter.value.search = tId;
  inspectOpen.value = false;
  page.value = 1;
  load();
}

function hasActiveFilters() {
  return !!(
    filter.value.search ||
    filter.value.category ||
    filter.value.action ||
    filter.value.actorKind ||
    filter.value.actorId ||
    filter.value.startDate ||
    filter.value.endDate
  );
}

onMounted(() => {
  load();
  unbinds.push(on('audit:logged', (entry) => {
    if (page.value === 1 && !hasActiveFilters()) {
      items.value.unshift({ ...entry, metadata: entry.metadata || {} });
      if (items.value.length > limit.value) items.value.pop();
      total.value++;
    } else {
      newLogsPending.value++;
      total.value++;
    }
  }));
});

onUnmounted(() => {
  for (const fn of unbinds) fn();
  clearTimeout(debounceTimer);
});
</script>

<template>
  <div class="audit-page">
    <!-- Header -->
    <div class="page-header">
      <div>
        <div class="flex items-center gap-2">
          <h1 class="page-title">Audit Log</h1>
          <span class="badge badge-green" style="font-size: 10px; display: inline-flex; align-items: center; gap: 4px;">
            <span style="width:6px;height:6px;border-radius:50%;background:var(--success-2);box-shadow:0 0 6px var(--success-2);"></span>
            Realtime
          </span>
        </div>
        <p class="page-sub">{{ total }} hoạt động được ghi vết · lưu trữ toàn vẹn hệ thống</p>
      </div>
      <div class="flex gap-2">
        <StButton variant="ghost" size="sm" @click="resetFilters" title="Đặt lại bộ lọc">
          <span class="material-symbols-outlined symbol-sm">filter_alt_off</span>
          Đặt lại
        </StButton>
        <StButton variant="secondary" size="sm" @click="load" title="Tải lại dữ liệu">
          <span class="material-symbols-outlined symbol-sm">refresh</span>
          Làm mới
        </StButton>
      </div>
    </div>

    <!-- Realtime banner -->
    <Transition name="route">
      <div v-if="newLogsPending > 0" class="realtime-banner" @click="load">
        <span class="material-symbols-outlined symbol-sm">bolt</span>
        <span>Có <strong>{{ newLogsPending }}</strong> hoạt động mới — Nhấp để tải lại danh sách</span>
      </div>
    </Transition>

    <!-- Quick Chips Bar -->
    <div class="quick-chips-bar">
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === 'all' }]"
        @click="applyQuickChip('all')"
      >
        Tất cả
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === 'today' }]"
        @click="applyQuickChip('today')"
      >
        📅 Hôm nay
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === '7days' }]"
        @click="applyQuickChip('7days')"
      >
        7 ngày qua
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === '30days' }]"
        @click="applyQuickChip('30days')"
      >
        30 ngày qua
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === 'ticket' }]"
        @click="applyQuickChip('ticket')"
      >
        🎫 Vé
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === 'staff' }]"
        @click="applyQuickChip('staff')"
      >
        👤 Nhân sự
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === 'config' }]"
        @click="applyQuickChip('config')"
      >
        ⚙️ Cấu hình
      </button>
      <button
        type="button"
        :class="['chip-btn', { active: activeQuickChip === 'ai' }]"
        @click="applyQuickChip('ai')"
      >
        🤖 Trợ lý AI
      </button>
    </div>

    <!-- Advanced Filter Toolbar -->
    <div class="card toolbar-card">
      <div class="filter-grid">
        <!-- Search keyword -->
        <div class="filter-group filter-search">
          <label class="filter-label">Tìm kiếm</label>
          <div class="search-input-wrap">
            <span class="material-symbols-outlined search-icon">search</span>
            <input
              v-model="filter.search"
              placeholder="Tên actor, ID, hành động, metadata..."
              class="toolbar-input"
              @input="onSearchInput"
            />
          </div>
        </div>

        <!-- Category -->
        <div class="filter-group">
          <label class="filter-label">Danh mục</label>
          <select v-model="filter.category" class="toolbar-select" @change="onCategoryChange">
            <option v-for="c in CATEGORIES" :key="c.id" :value="c.id">{{ c.label }}</option>
          </select>
        </div>

        <!-- Action -->
        <div class="filter-group">
          <label class="filter-label">Hành động</label>
          <select v-model="filter.action" class="toolbar-select" @change="onFilterChange">
            <option value="">Tất cả hành động</option>
            <option v-for="a in availableActions" :key="a" :value="a">{{ a }}</option>
          </select>
        </div>

        <!-- Actor Kind -->
        <div class="filter-group">
          <label class="filter-label">Loại tác tử</label>
          <select v-model="filter.actorKind" class="toolbar-select" @change="onFilterChange">
            <option value="">Tất cả loại</option>
            <option value="user">👤 User</option>
            <option value="bot">🤖 Bot</option>
            <option value="system">⚙️ System</option>
            <option value="ai">🧠 AI</option>
          </select>
        </div>

        <!-- Date Range: From -->
        <div class="filter-group">
          <label class="filter-label">Từ ngày</label>
          <input
            v-model="filter.startDate"
            type="date"
            class="toolbar-input"
            @change="onFilterChange"
          />
        </div>

        <!-- Date Range: To -->
        <div class="filter-group">
          <label class="filter-label">Đến ngày</label>
          <input
            v-model="filter.endDate"
            type="date"
            class="toolbar-input"
            @change="onFilterChange"
          />
        </div>

        <!-- Page size -->
        <div class="filter-group filter-sm">
          <label class="filter-label">Hiển thị</label>
          <select v-model.number="limit" class="toolbar-select" @change="onLimitChange">
            <option :value="25">25 / trang</option>
            <option :value="50">50 / trang</option>
            <option :value="100">100 / trang</option>
          </select>
        </div>
      </div>
    </div>

    <!-- Audit Log Table -->
    <div class="card table-card" style="padding: 0; overflow: hidden;">
      <div v-if="loading" class="empty" style="padding: 40px;">
        <span class="material-symbols-outlined spin" style="font-size: 28px;">progress_activity</span>
        <div style="margin-top: 8px;">Đang tải danh sách kiểm toán...</div>
      </div>
      <div v-else-if="!items.length" class="empty" style="padding: 40px;">
        <span class="material-symbols-outlined" style="font-size: 32px; opacity: 0.4;">search_off</span>
        <div style="margin-top: 8px;">Không tìm thấy bản ghi kiểm toán nào</div>
      </div>
      <div v-else class="table-wrap">
        <table class="audit-table">
          <thead>
            <tr>
              <th style="width: 170px;">Thời gian</th>
              <th style="width: 220px;">Hành động</th>
              <th style="width: 180px;">Tác tử</th>
              <th style="width: 130px;">Đối tượng</th>
              <th>Chi tiết</th>
              <th style="width: 80px; text-align: right;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in items" :key="e.id" class="audit-row">
              <td>
                <div style="font-size: 12px; font-weight: 500;">{{ formatTime(e.createdAt) }}</div>
                <div class="muted text-xs">{{ formatRelativeTime(e.createdAt) }}</div>
              </td>
              <td>
                <span :class="['badge', categoryBadgeClass(e.action)]" style="font-size: 11px;">
                  {{ e.action }}
                </span>
              </td>
              <td>
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span class="actor-kind-tag" :title="e.actorKind">{{ actorKindLabel(e.actorKind) }}</span>
                  <strong style="font-size: 12.5px;">{{ e.actorName }}</strong>
                </div>
                <div class="muted text-xs" style="font-family: monospace;">{{ e.actorId }}</div>
              </td>
              <td>
                <RouterLink
                  v-if="e.ticketId"
                  :to="`/tickets/${e.ticketId}`"
                  class="ticket-link"
                  title="Xem chi tiết ticket"
                >
                  🎫 #{{ e.ticket?.ticketNum ? String(e.ticket.ticketNum).padStart(4, '0') : e.ticketId.slice(0, 8) }}
                </RouterLink>
                <span v-else class="muted text-xs">—</span>
              </td>
              <td>
                <div class="meta-snippet" :title="JSON.stringify(e.metadata)">
                  <template v-if="e.metadata && Object.keys(e.metadata).length">
                    <span v-for="(v, k) in e.metadata" :key="k" class="meta-pill">
                      <strong>{{ k }}:</strong> {{ typeof v === 'object' ? JSON.stringify(v) : v }}
                    </span>
                  </template>
                  <span v-else class="muted text-xs">—</span>
                </div>
              </td>
              <td style="text-align: right;">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm inspect-btn"
                  title="Soi chi tiết bản ghi này"
                  @click="openInspect(e)"
                >
                  <span class="material-symbols-outlined symbol-sm">search_check</span>
                  Soi
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Pagination Bar -->
      <div v-if="totalPages > 1" style="padding: 10px 16px; border-top: 1px solid var(--outline-variant);">
        <PaginationBar
          :page="page"
          :total-pages="totalPages"
          :total="total"
          :disabled="loading"
          @update:page="onPageChange"
        />
      </div>
    </div>

    <!-- Inspector Modal -->
    <Modal
      v-if="inspectOpen"
      :model-value="inspectOpen"
      size="lg"
      title="🔎 Soi chi tiết kiểm toán (Inspector)"
      @close="inspectOpen = false"
    >
      <div v-if="inspectEntry" class="inspector-content">
        <!-- Overview Grid -->
        <div class="inspector-overview-grid">
          <div class="inspector-field">
            <span class="field-label">ID bản ghi</span>
            <code class="field-val">{{ inspectEntry.id }}</code>
          </div>
          <div class="inspector-field">
            <span class="field-label">Thời điểm</span>
            <span class="field-val">{{ formatTime(inspectEntry.createdAt) }} ({{ formatRelativeTime(inspectEntry.createdAt) }})</span>
          </div>
          <div class="inspector-field">
            <span class="field-label">Hành động</span>
            <span :class="['badge', categoryBadgeClass(inspectEntry.action)]">{{ inspectEntry.action }}</span>
          </div>
          <div class="inspector-field">
            <span class="field-label">Tác tử thực hiện</span>
            <div class="flex items-center gap-1">
              <span class="actor-kind-tag">{{ actorKindLabel(inspectEntry.actorKind) }}</span>
              <strong>{{ inspectEntry.actorName }}</strong>
              <code class="text-xs muted">({{ inspectEntry.actorId }})</code>
            </div>
          </div>
          <div v-if="inspectEntry.ticketId" class="inspector-field">
            <span class="field-label">Ticket liên kết</span>
            <RouterLink :to="`/tickets/${inspectEntry.ticketId}`" class="ticket-link">
              🎫 Ticket #{{ inspectEntry.ticket?.ticketNum ? String(inspectEntry.ticket.ticketNum).padStart(4, '0') : inspectEntry.ticketId }}
              <span v-if="inspectEntry.ticket?.status" class="muted text-xs">({{ inspectEntry.ticket.status }})</span>
            </RouterLink>
          </div>
        </div>

        <!-- Key-Value Metadata Attributes -->
        <div v-if="metadataAttributes.length" class="inspector-section">
          <h3 class="section-title">Thuộc tính trích xuất</h3>
          <div class="attr-table-wrap">
            <table class="attr-table">
              <tbody>
                <tr v-for="attr in metadataAttributes" :key="attr.key">
                  <td class="attr-key">{{ attr.key }}</td>
                  <td class="attr-val">{{ attr.value }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Visual Diff (if changes or before/after exist) -->
        <div v-if="diffData" class="inspector-section">
          <h3 class="section-title">Biến động dữ liệu (Visual Diff)</h3>
          <div v-if="diffData.before !== undefined || diffData.after !== undefined" class="diff-grid">
            <div class="diff-col diff-before">
              <div class="diff-header">Trước khi thay đổi (Before)</div>
              <pre class="diff-pre"><code>{{ JSON.stringify(diffData.before, null, 2) }}</code></pre>
            </div>
            <div class="diff-col diff-after">
              <div class="diff-header">Sau khi thay đổi (After)</div>
              <pre class="diff-pre"><code>{{ JSON.stringify(diffData.after, null, 2) }}</code></pre>
            </div>
          </div>
          <div v-else-if="diffData.changes" class="diff-changes">
            <pre class="diff-pre"><code>{{ JSON.stringify(diffData.changes, null, 2) }}</code></pre>
          </div>
        </div>

        <!-- Formatted JSON Viewer -->
        <div class="inspector-section">
          <div class="flex justify-between items-center mb-1">
            <h3 class="section-title" style="margin: 0;">Toàn bộ Metadata (JSON)</h3>
            <button type="button" class="btn btn-ghost btn-sm" @click="copyJson">
              <span class="material-symbols-outlined symbol-sm">content_copy</span>
              {{ copySuccess ? 'Đã sao chép!' : 'Sao chép JSON' }}
            </button>
          </div>
          <pre class="json-pre"><code>{{ formattedMetadata }}</code></pre>
        </div>
      </div>

      <template #actions="{ close }">
        <div class="flex justify-between items-center w-full" style="width: 100%;">
          <div class="flex gap-1">
            <button
              v-if="inspectEntry?.actorId"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="filterByActor(inspectEntry.actorId)"
            >
              🔍 Lọc theo tác tử này
            </button>
            <button
              v-if="inspectEntry?.action"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="filterByAction(inspectEntry.action)"
            >
              🔍 Lọc theo hành động này
            </button>
            <button
              v-if="inspectEntry?.ticketId"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="filterByTicket(inspectEntry.ticketId)"
            >
              🔍 Lọc theo ticket này
            </button>
          </div>
          <StButton variant="primary" size="sm" @click="close">Đóng</StButton>
        </div>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.audit-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.realtime-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(34, 197, 94, 0.12);
  border: 1px solid rgba(34, 197, 94, 0.3);
  color: var(--success-2, #22c55e);
  padding: 10px 16px;
  border-radius: var(--r-md);
  font-size: 13px;
  cursor: pointer;
  transition: all var(--t-fast) var(--ease-out);
}
.realtime-banner:hover {
  background: rgba(34, 197, 94, 0.2);
}

.quick-chips-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.chip-btn {
  background: var(--surface-container-low);
  border: 1px solid var(--outline-variant);
  color: var(--on-surface-variant);
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--t-fast) var(--ease-out);
}
.chip-btn:hover {
  background: var(--surface-container-high);
  color: var(--on-surface);
}
.chip-btn.active {
  background: var(--primary);
  color: var(--on-primary);
  border-color: var(--primary);
  box-shadow: 0 0 8px var(--brand-glow);
}

.toolbar-card {
  padding: 16px;
}

.filter-grid {
  display: grid;
  grid-template-columns: 2fr 1fr 1fr 1fr 1fr 1fr auto;
  gap: 12px;
  align-items: flex-end;
}

@media (max-width: 1200px) {
  .filter-grid {
    grid-template-columns: 1fr 1fr 1fr;
  }
}

@media (max-width: 768px) {
  .filter-grid {
    grid-template-columns: 1fr;
  }
}

.filter-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.filter-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--on-surface-variant);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.search-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 10px;
  font-size: 18px;
  color: var(--outline);
  pointer-events: none;
}

.toolbar-input {
  width: 100%;
  padding: 8px 12px;
  font-size: 13px;
  border-radius: var(--r-sm);
  border: 1px solid var(--outline-variant);
  background: var(--surface-container-lowest);
  color: var(--on-surface);
}

.filter-search .toolbar-input {
  padding-left: 34px;
}

.toolbar-select {
  width: 100%;
  padding: 8px 10px;
  font-size: 13px;
  border-radius: var(--r-sm);
  border: 1px solid var(--outline-variant);
  background: var(--surface-container-lowest);
  color: var(--on-surface);
}

.audit-table {
  width: 100%;
  border-collapse: collapse;
}

.audit-table th {
  padding: 12px 16px;
  font-size: 12px;
  font-weight: 600;
  color: var(--on-surface-variant);
  text-align: left;
  background: var(--surface-container);
  border-bottom: 1px solid var(--outline-variant);
}

.audit-table td {
  padding: 12px 16px;
  font-size: 13px;
  border-bottom: 1px solid var(--outline-variant);
  vertical-align: middle;
}

.audit-row:hover {
  background: var(--surface-container-low);
}

.actor-kind-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--surface-container-high);
  color: var(--on-surface-variant);
}

.ticket-link {
  color: var(--brand-2, #38bdf8);
  font-weight: 600;
  font-size: 12px;
  text-decoration: none;
}
.ticket-link:hover {
  text-decoration: underline;
}

.meta-snippet {
  max-width: 380px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: flex;
  gap: 6px;
  flex-wrap: nowrap;
}

.meta-pill {
  font-size: 11px;
  background: var(--surface-container);
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--on-surface-variant);
  border: 1px solid var(--outline-variant);
  white-space: nowrap;
}

.inspect-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
}

/* Inspector Modal Styling */
.inspector-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 70vh;
  overflow-y: auto;
  padding-right: 4px;
}

.inspector-overview-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  background: var(--surface-container);
  padding: 14px;
  border-radius: var(--r-md);
  border: 1px solid var(--outline-variant);
}

.inspector-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.field-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--on-surface-variant);
  text-transform: uppercase;
}

.field-val {
  font-size: 13px;
  color: var(--on-surface);
}

.section-title {
  font-size: 13px;
  font-weight: 700;
  margin: 0 0 8px;
  color: var(--on-surface);
}

.attr-table-wrap {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  overflow: hidden;
}

.attr-table {
  width: 100%;
  border-collapse: collapse;
}

.attr-table td {
  padding: 8px 12px;
  font-size: 12.5px;
  border-bottom: 1px solid var(--outline-variant);
}
.attr-table tr:last-child td {
  border-bottom: 0;
}

.attr-key {
  font-weight: 600;
  color: var(--on-surface-variant);
  width: 35%;
  background: var(--surface-container-low);
}

.attr-val {
  color: var(--on-surface);
  font-family: monospace;
  word-break: break-all;
}

.diff-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.diff-col {
  border-radius: var(--r-sm);
  border: 1px solid var(--outline-variant);
  overflow: hidden;
}

.diff-header {
  padding: 6px 12px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
}

.diff-before .diff-header {
  background: rgba(239, 68, 68, 0.15);
  color: #ef4444;
}

.diff-after .diff-header {
  background: rgba(34, 197, 94, 0.15);
  color: #22c55e;
}

.diff-pre {
  margin: 0;
  padding: 10px 12px;
  font-size: 12px;
  background: var(--surface-container-lowest);
  max-height: 200px;
  overflow-y: auto;
}

.json-pre {
  margin: 0;
  padding: 12px;
  border-radius: var(--r-md);
  background: var(--surface-container-lowest);
  border: 1px solid var(--outline-variant);
  font-size: 12px;
  line-height: 1.5;
  max-height: 260px;
  overflow-y: auto;
  color: var(--on-surface);
}
</style>
