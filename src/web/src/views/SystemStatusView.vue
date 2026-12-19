<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { SystemAPI } from '../api/endpoints';
import { on } from '../socket';
import { formatBytes, formatDuration, formatRelative, formatNumber, usageLevel } from '../utils/format';
import StButton from '../components/StButton.vue';
import StatCard from '../components/StatCard.vue';
import StatusBadge from '../components/StatusBadge.vue';
import Sparkline from '../components/Sparkline.vue';

const REFRESH_MS = 30_000;
const HISTORY_SIZE = 120;

const snapshot = ref(null);
const history = ref([]);
const loading = ref(true);
const error = ref('');
const lastLoadedAt = ref(null);
let timer = null;
let unbind = null;

async function load({ silent = false } = {}) {
  if (!silent) loading.value = true;
  try {
    const data = await SystemAPI.status();
    snapshot.value = data.snapshot;
    history.value = data.history;
    lastLoadedAt.value = Date.now();
    error.value = '';
  } catch (err) {
    error.value = err?.response?.data?.message || 'Không tải được trạng thái hệ thống';
  } finally {
    loading.value = false;
  }
}

const host = computed(() => snapshot.value?.host);
const bot = computed(() => snapshot.value?.bot);
const database = computed(() => snapshot.value?.database);
const proc = computed(() => snapshot.value?.process);

const botTone = computed(() => (bot.value?.online ? 'ok' : bot.value?.state === 'unknown' ? 'neutral' : 'danger'));
const series = (key) => history.value.map((sample) => sample[key]);

const charts = computed(() => [
  { key: 'cpu', title: 'CPU máy chủ', unit: '%', max: 100, color: 'var(--primary)', latest: host.value?.cpuPercent },
  { key: 'memory', title: 'RAM máy chủ', unit: '%', max: 100, color: 'var(--orange)', latest: host.value?.memory?.percent },
  { key: 'rssMb', title: 'RAM tiến trình API', unit: ' MB', max: Math.max(256, ...series('rssMb').filter(Number.isFinite)), color: 'var(--success-2)', latest: proc.value ? Math.round(proc.value.rssBytes / 1048576) : null },
  { key: 'loopP99', title: 'Độ trễ event loop (p99)', unit: ' ms', max: Math.max(50, ...series('loopP99').filter(Number.isFinite)), color: 'var(--error)', latest: proc.value?.eventLoopDelayMs?.p99 },
]);

onMounted(() => {
  void load();
  timer = setInterval(() => { if (document.visibilityState === 'visible') void load({ silent: true }); }, REFRESH_MS);
  unbind = on('system:metrics', (sample) => {
    history.value.push(sample);
    if (history.value.length > HISTORY_SIZE) history.value.shift();
  });
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  unbind?.();
});
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Trạng thái hệ thống</h1>
        <p class="page-sub">
          Theo dõi bot, API, cơ sở dữ liệu và tài nguyên máy chủ
          <template v-if="lastLoadedAt"> · cập nhật {{ formatRelative(lastLoadedAt) }}</template>
        </p>
      </div>
      <StButton variant="ghost" :disabled="loading" @click="load()">
        <span class="material-symbols-outlined symbol-sm">refresh</span> Làm mới
      </StButton>
    </div>

    <div v-if="error" class="card ops-alert tone-danger" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span class="flex-1">{{ error }}</span>
      <StButton size="sm" @click="load()">Thử lại</StButton>
    </div>

    <div class="stat-grid">
      <StatCard
        label="Bot Discord"
        icon="smart_toy"
        :loading="loading"
        :tone="botTone"
        :value="bot?.online ? 'Online' : bot?.state === 'unknown' ? 'Chưa rõ' : 'Offline'"
        :sub="bot?.lastSeenAt ? `Heartbeat ${formatRelative(bot.lastSeenAt)}` : 'Chưa nhận heartbeat từ bot'"
      />
      <StatCard
        label="Độ trễ Discord"
        icon="network_ping"
        :loading="loading"
        :value="bot?.pingMs != null ? `${bot.pingMs} ms` : '—'"
        :sub="bot?.guilds != null ? `${formatNumber(bot.guilds)} máy chủ · ${formatNumber(bot.users)} thành viên` : ''"
      />
      <StatCard
        label="Cơ sở dữ liệu"
        icon="database"
        :loading="loading"
        :tone="database?.ok ? 'ok' : 'danger'"
        :value="database?.ok ? 'Hoạt động' : 'Lỗi'"
        :sub="database?.ok ? `${database.latencyMs} ms · ${formatBytes(database.sizeBytes)}` : 'Không truy vấn được DB'"
      />
      <StatCard
        label="API đã chạy"
        icon="schedule"
        :loading="loading"
        :value="proc ? formatDuration(proc.uptimeSeconds) : '—'"
        :sub="snapshot ? `v${snapshot.app.version} · Node ${snapshot.app.nodeVersion}` : ''"
      />
      <StatCard
        label="CPU"
        icon="memory"
        :loading="loading"
        :tone="usageLevel(host?.cpuPercent) === 'ok' ? 'neutral' : usageLevel(host?.cpuPercent)"
        :value="host ? `${host.cpuPercent}%` : '—'"
        :sub="host ? `${host.cpuCount} nhân · ${host.cpuModel}` : ''"
      />
      <StatCard
        label="RAM máy chủ"
        icon="developer_board"
        :loading="loading"
        :tone="usageLevel(host?.memory?.percent) === 'ok' ? 'neutral' : usageLevel(host?.memory?.percent)"
        :value="host ? `${host.memory.percent}%` : '—'"
        :sub="host ? `${formatBytes(host.memory.used)} / ${formatBytes(host.memory.total)}` : ''"
      />
      <StatCard
        label="Ổ đĩa"
        icon="hard_drive"
        :loading="loading"
        :tone="usageLevel(host?.disk?.percent) === 'ok' ? 'neutral' : usageLevel(host?.disk?.percent)"
        :value="host?.disk ? `${host.disk.percent}%` : '—'"
        :sub="host?.disk ? `Còn trống ${formatBytes(host.disk.free)}` : 'Không đọc được dung lượng'"
      />
      <StatCard
        label="Kết nối realtime"
        icon="sensors"
        :loading="loading"
        :value="snapshot ? formatNumber(snapshot.realtime.connections) : '—'"
        :sub="proc ? `RAM API ${formatBytes(proc.rssBytes)}` : ''"
      />
    </div>

    <div class="grid-2 ops-chart-grid">
      <div v-for="chart in charts" :key="chart.key" class="card ops-chart-card">
        <div class="ops-chart-head">
          <span class="ops-chart-title">{{ chart.title }}</span>
          <strong>{{ chart.latest != null ? `${chart.latest}${chart.unit}` : '—' }}</strong>
        </div>
        <Sparkline :values="series(chart.key)" :max="chart.max" :color="chart.color" :label="chart.title" />
        <div class="ops-chart-foot muted2 text-xs">{{ history.length }} mẫu · mỗi 30 giây · tối đa 1 giờ</div>
      </div>
    </div>

    <div v-if="snapshot" class="card ops-kv-card">
      <h3 class="ops-section-title">Thông tin chi tiết</h3>
      <dl class="ops-kv">
        <div><dt>Hệ điều hành</dt><dd>{{ host.platform }} ({{ host.arch }})</dd></div>
        <div><dt>Máy chủ chạy được</dt><dd>{{ formatDuration(host.uptimeSeconds) }}</dd></div>
        <div><dt>Môi trường</dt><dd>{{ snapshot.app.nodeEnv }}</dd></div>
        <div><dt>PID API</dt><dd>{{ proc.pid }}</dd></div>
        <div><dt>Heap sử dụng</dt><dd>{{ formatBytes(proc.heapUsedBytes) }} / {{ formatBytes(proc.heapTotalBytes) }}</dd></div>
        <div><dt>Event loop p50 / max</dt><dd>{{ proc.eventLoopDelayMs.p50 }} ms / {{ proc.eventLoopDelayMs.max }} ms</dd></div>
        <div><dt>Bot chạy được</dt><dd>{{ bot?.uptimeSeconds != null ? formatDuration(bot.uptimeSeconds) : '—' }}</dd></div>
        <div><dt>Số lệnh bot</dt><dd>{{ bot?.commands ?? '—' }}</dd></div>
        <div><dt>Phiên bản bot</dt><dd>{{ bot?.version || '—' }}</dd></div>
        <div><dt>Trạng thái bot</dt><dd><StatusBadge :status="bot?.state === 'online' ? 'online' : bot?.state === 'offline' ? 'offline' : 'unknown'" /></dd></div>
      </dl>
    </div>
  </section>
</template>
