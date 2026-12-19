<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { SecurityAPI } from '../api/endpoints';
import { on } from '../socket';
import { useToast } from '../stores/toast';
import { formatDateTime, formatNumber, formatRelative } from '../utils/format';
import StButton from '../components/StButton.vue';
import Tabs from '../components/Tabs.vue';
import StatCard from '../components/StatCard.vue';
import StatusBadge from '../components/StatusBadge.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';

const PAGE_SIZE = 50;
const TABS = [
  { value: 'overview', label: 'Tổng quan', icon: 'shield' },
  { value: 'events', label: 'Nhật ký bảo mật', icon: 'history' },
  { value: 'sessions', label: 'Phiên đăng nhập', icon: 'devices' },
];
const RANGES = [
  { value: '', label: 'Mọi lúc' },
  { value: '1h', label: '1 giờ qua' },
  { value: '24h', label: '24 giờ qua' },
  { value: '7d', label: '7 ngày qua' },
  { value: '30d', label: '30 ngày qua' },
];
const SEVERITY_LABEL = { info: 'Thông tin', warning: 'Cảnh báo', critical: 'Nghiêm trọng' };

const toast = useToast();
const tab = ref('overview');
const overview = ref(null);
const overviewLoading = ref(true);
const overviewError = ref('');

const events = ref([]);
const eventsTotal = ref(0);
const eventsLoading = ref(false);
const filters = reactive({ severity: '', type: '', ip: '', range: '24h' });

const sessions = ref([]);
const sessionsLoading = ref(false);
let unbind = null;

const posture = computed(() => overview.value?.posture);
const summary = computed(() => overview.value?.summary);
const gradeTone = computed(() => ({ A: 'ok', B: 'ok', C: 'warn', D: 'danger' }[posture.value?.grade] || 'neutral'));
const orderedChecks = computed(() => {
  const rank = { fail: 0, warn: 1, pass: 2 };
  return [...(posture.value?.checks || [])].sort((a, b) => rank[a.status] - rank[b.status]);
});
const hasMoreEvents = computed(() => events.value.length < eventsTotal.value);

async function loadOverview() {
  overviewLoading.value = true;
  try {
    overview.value = await SecurityAPI.overview();
    overviewError.value = '';
  } catch (err) {
    overviewError.value = err?.response?.data?.message || 'Không tải được tổng quan bảo mật';
  } finally {
    overviewLoading.value = false;
  }
}

function eventQuery(offset = 0) {
  return {
    limit: PAGE_SIZE,
    offset,
    ...(filters.severity ? { severity: filters.severity } : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.ip.trim() ? { ip: filters.ip.trim() } : {}),
    ...(filters.range ? { range: filters.range } : {}),
  };
}

async function loadEvents() {
  eventsLoading.value = true;
  try {
    const data = await SecurityAPI.events(eventQuery(0));
    events.value = data.items;
    eventsTotal.value = data.total;
  } catch {
    toast.error('Không tải được nhật ký bảo mật');
  } finally {
    eventsLoading.value = false;
  }
}

async function loadMoreEvents() {
  try {
    const data = await SecurityAPI.events(eventQuery(events.value.length));
    const known = new Set(events.value.map((item) => item.id));
    events.value.push(...data.items.filter((item) => !known.has(item.id)));
    eventsTotal.value = data.total;
  } catch {
    toast.error('Không tải thêm được sự kiện');
  }
}

async function loadSessions() {
  sessionsLoading.value = true;
  try {
    sessions.value = await SecurityAPI.sessions();
  } catch {
    toast.error('Không tải được danh sách phiên');
  } finally {
    sessionsLoading.value = false;
  }
}

async function revoke(session) {
  if (!confirm(`Thu hồi phiên đăng nhập của ${session.username || session.discordId}?`)) return;
  try {
    await SecurityAPI.revokeSession(session.id);
    sessions.value = sessions.value.filter((item) => item.id !== session.id);
    toast.success('Đã thu hồi phiên đăng nhập');
    void loadOverview();
  } catch (err) {
    toast.error(err?.response?.data?.message || 'Không thể thu hồi phiên');
  }
}

function filterByIp(ip) {
  const rangeWillChange = filters.range !== '';
  filters.ip = ip;
  filters.range = '';
  tab.value = 'events';
  // Nếu range đổi thì watcher đã tự tải lại; chỉ tải thủ công khi chỉ có IP thay đổi.
  if (!rangeWillChange) void loadEvents();
}

function metadataText(metadata) {
  const entries = Object.entries(metadata || {});
  return entries.length ? entries.map(([key, value]) => `${key}: ${value}`).join(' · ') : '';
}

function severityStatus(severity) {
  return severity === 'critical' ? 'critical' : severity === 'warning' ? 'warning' : 'info';
}

function refreshCurrentTab() {
  if (tab.value === 'overview') return loadOverview();
  if (tab.value === 'events') return loadEvents();
  return loadSessions();
}

watch(tab, (value) => {
  if (value === 'events' && !events.value.length) void loadEvents();
  if (value === 'sessions' && !sessions.value.length) void loadSessions();
});
watch(() => [filters.severity, filters.type, filters.range], () => { void loadEvents(); });

onMounted(() => {
  void loadOverview();
  unbind = on('security:event', (event) => {
    if (tab.value !== 'events') return;
    const matches = (!filters.severity || filters.severity === event.severity)
      && (!filters.type || filters.type === event.type)
      && (!filters.ip.trim() || filters.ip.trim() === event.ip);
    if (!matches || events.value.some((item) => item.id === event.id)) return;
    events.value.unshift(event);
    eventsTotal.value += 1;
  });
});
onBeforeUnmount(() => unbind?.());
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Trung tâm bảo mật</h1>
        <p class="page-sub">Giám sát cấu hình, nhật ký tấn công và phiên đăng nhập của dashboard + bot</p>
      </div>
      <StButton variant="ghost" @click="refreshCurrentTab">
        <span class="material-symbols-outlined symbol-sm">refresh</span> Làm mới
      </StButton>
    </div>

    <Tabs v-model="tab" :tabs="TABS" class="ops-tabs" />

    <!-- ── Tổng quan ── -->
    <template v-if="tab === 'overview'">
      <div v-if="overviewError" class="card ops-alert tone-danger" role="alert">
        <span class="material-symbols-outlined" aria-hidden="true">error</span>
        <span class="flex-1">{{ overviewError }}</span>
        <StButton size="sm" @click="loadOverview">Thử lại</StButton>
      </div>

      <div class="stat-grid">
        <StatCard
          label="Điểm bảo mật"
          icon="verified_user"
          :loading="overviewLoading"
          :tone="gradeTone"
          :value="posture ? `${posture.score}/100` : '—'"
          :sub="posture ? `Hạng ${posture.grade} · ${posture.counts.fail} lỗi · ${posture.counts.warn} cảnh báo` : ''"
        />
        <StatCard
          label="Nghiêm trọng (24h)"
          icon="gpp_maybe"
          :loading="overviewLoading"
          :tone="summary?.severity.critical ? 'danger' : 'ok'"
          :value="summary ? formatNumber(summary.severity.critical) : '—'"
          sub="Khoá đăng nhập, dò bot secret, reuse token"
        />
        <StatCard
          label="Cảnh báo (24h)"
          icon="warning"
          :loading="overviewLoading"
          :tone="summary?.severity.warning ? 'warn' : 'ok'"
          :value="summary ? formatNumber(summary.severity.warning) : '—'"
          sub="Đăng nhập sai, origin/host lạ, rate limit"
        />
        <StatCard
          label="Phiên đang hoạt động"
          icon="devices"
          :loading="overviewLoading"
          :value="overview ? formatNumber(overview.activeSessions) : '—'"
          sub="Thiết bị đang đăng nhập dashboard"
        />
      </div>

      <div class="grid-2 ops-overview-grid">
        <div class="card">
          <h3 class="ops-section-title">Kiểm tra cấu hình</h3>
          <SkeletonBlock v-if="overviewLoading" :lines="6" :height="40" :gap="10" />
          <ul v-else class="ops-list">
            <li v-for="check in orderedChecks" :key="check.id" class="ops-list-item check-row" :class="`check-${check.status}`">
              <StatusBadge :status="check.status" />
              <div class="flex-1">
                <div class="check-title">{{ check.title }}</div>
                <div class="muted text-sm">{{ check.detail }}</div>
                <div v-if="check.fix" class="check-fix">
                  <span class="material-symbols-outlined symbol-sm" aria-hidden="true">build</span>{{ check.fix }}
                </div>
              </div>
            </li>
          </ul>
        </div>

        <div class="card">
          <h3 class="ops-section-title">24 giờ qua</h3>
          <SkeletonBlock v-if="overviewLoading" :lines="5" :height="28" :gap="12" />
          <template v-else-if="summary">
            <EmptyState v-if="!summary.byType.length" icon="verified" title="Không có sự kiện đáng chú ý" description="Chưa ghi nhận hành vi bất thường nào." />
            <ul v-else class="ops-list">
              <li v-for="row in summary.byType" :key="row.type" class="ops-list-item">
                <span class="flex-1">{{ row.label }}</span>
                <span class="badge badge-gray">{{ formatNumber(row.count) }}</span>
              </li>
            </ul>
            <template v-if="summary.topIps.length">
              <h3 class="ops-section-title" style="margin-top: 20px;">IP đáng ngờ nhất</h3>
              <ul class="ops-list">
                <li v-for="row in summary.topIps" :key="row.ip" class="ops-list-item">
                  <code class="flex-1">{{ row.ip }}</code>
                  <span class="badge badge-orange">{{ formatNumber(row.count) }} lần</span>
                  <button class="btn btn-ghost btn-sm" @click="filterByIp(row.ip)">Xem log</button>
                </li>
              </ul>
            </template>
          </template>
        </div>
      </div>
    </template>

    <!-- ── Nhật ký ── -->
    <template v-else-if="tab === 'events'">
      <div class="filters">
        <select v-model="filters.severity" aria-label="Mức độ">
          <option value="">Mọi mức độ</option>
          <option v-for="(label, key) in SEVERITY_LABEL" :key="key" :value="key">{{ label }}</option>
        </select>
        <select v-model="filters.type" aria-label="Loại sự kiện">
          <option value="">Mọi loại</option>
          <option v-for="type in overview?.eventTypes || []" :key="type.type" :value="type.type">{{ type.label }}</option>
        </select>
        <select v-model="filters.range" aria-label="Khoảng thời gian">
          <option v-for="range in RANGES" :key="range.value" :value="range.value">{{ range.label }}</option>
        </select>
        <input v-model="filters.ip" placeholder="Lọc theo IP…" aria-label="Lọc theo IP" @keyup.enter="loadEvents" />
      </div>

      <div class="card ops-list-card">
        <SkeletonBlock v-if="eventsLoading && !events.length" :lines="6" :height="40" :gap="12" />
        <EmptyState v-else-if="!events.length" icon="verified_user" title="Không có sự kiện" description="Không có sự kiện bảo mật nào khớp bộ lọc." />
        <div v-else class="table-wrap" style="border: 0;">
          <table>
            <thead>
              <tr><th>Thời gian</th><th>Mức độ</th><th>Sự kiện</th><th>Nguồn</th><th>Chi tiết</th></tr>
            </thead>
            <tbody>
              <tr v-for="event in events" :key="event.id">
                <td :title="formatDateTime(event.createdAt)" style="white-space: nowrap;">{{ formatRelative(event.createdAt) }}</td>
                <td><StatusBadge :status="severityStatus(event.severity)" :label="SEVERITY_LABEL[event.severity]" /></td>
                <td>
                  <strong>{{ event.label }}</strong>
                  <div v-if="event.actorName" class="muted text-xs">{{ event.actorName }}</div>
                </td>
                <td>
                  <button v-if="event.ip" class="link-btn" title="Lọc theo IP này" @click="filterByIp(event.ip)"><code>{{ event.ip }}</code></button>
                  <span v-else class="muted2">—</span>
                </td>
                <td class="muted text-xs" style="max-width: 360px; word-break: break-word;">
                  <div v-if="event.path">{{ event.path }}</div>
                  <div>{{ metadataText(event.metadata) }}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="hasMoreEvents" class="ops-load-more">
          <StButton variant="ghost" @click="loadMoreEvents">Tải thêm ({{ eventsTotal - events.length }})</StButton>
        </div>
      </div>
    </template>

    <!-- ── Phiên ── -->
    <template v-else>
      <div class="card ops-list-card">
        <SkeletonBlock v-if="sessionsLoading && !sessions.length" :lines="4" :height="44" :gap="12" />
        <EmptyState v-else-if="!sessions.length" icon="devices" title="Không có phiên nào" />
        <div v-else class="table-wrap" style="border: 0;">
          <table>
            <thead>
              <tr><th>Người dùng</th><th>Thiết bị</th><th>IP</th><th>Hoạt động gần nhất</th><th>Hết hạn</th><th></th></tr>
            </thead>
            <tbody>
              <tr v-for="session in sessions" :key="session.id">
                <td><strong>{{ session.username || '—' }}</strong><div class="muted2 text-xs">{{ session.discordId }}</div></td>
                <td>{{ session.device }}</td>
                <td><code>{{ session.ip || '—' }}</code></td>
                <td :title="formatDateTime(session.lastUsedAt)">{{ formatRelative(session.lastUsedAt) }}</td>
                <td :title="formatDateTime(session.expiresAt)">{{ formatRelative(session.expiresAt) }}</td>
                <td style="text-align: right;">
                  <button class="btn btn-danger btn-sm" @click="revoke(session)">Thu hồi</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>
