<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { StatsAPI, StaffAPI, TicketsAPI } from '../api/endpoints';
import { on } from '../socket';
import StButton from '../components/StButton.vue';

const overview = ref({ totalTickets: 0, openTickets: 0, claimedTickets: 0, closedTickets: 0 });
const chart = ref([]);
const byOption = ref([]);
const leaderboard = ref([]);
const recentTickets = ref([]);
const slaData = ref(null);
const loading = ref(true);
const liveLoading = ref(true);
const unbinds = [];

const pad4 = (n) => String(n ?? 0).padStart(4, '0');
const STATUS_LABEL = { open: 'Mở', claimed: 'Xử lý', closed: 'Đóng' };
const STATUS_BADGE = { open: 'badge-green', claimed: 'badge-yellow', closed: 'badge-gray' };
const PRIORITY_BADGE = { urgent: 'badge-red', high: 'badge-orange', normal: 'badge-gray' };

const activeTickets = computed(() => (overview.value.openTickets || 0) + (overview.value.claimedTickets || 0));
const closeRate = computed(() => {
  const total = overview.value.totalTickets || 0;
  if (!total) return 0;
  return Math.round(((overview.value.closedTickets || 0) / total) * 100);
});
const topOption = computed(() => byOption.value?.[0]?.optionName || 'Chưa có dữ liệu');

async function load() {
  loading.value = true;
  try {
    const [ov, ch, bo, lb, sla] = await Promise.all([
      StatsAPI.overview(),
      StatsAPI.chart(14),
      StatsAPI.byOption(),
      StaffAPI.leaderboard(),
      StatsAPI.sla().catch(() => null),
    ]);
    overview.value = ov;
    chart.value = ch.chart;
    byOption.value = bo;
    leaderboard.value = lb.leaderboard;
    slaData.value = sla;
  } finally {
    loading.value = false;
  }
}

async function loadRecentTickets() {
  liveLoading.value = true;
  try {
    const res = await TicketsAPI.list({ limit: 5, sortBy: 'openedAt', sortDir: 'desc' });
    recentTickets.value = res.tickets || res || [];
  } catch (err) {
    console.error('Lỗi load recent tickets:', err);
  } finally {
    liveLoading.value = false;
  }
}

onMounted(() => {
  load();
  loadRecentTickets();

  // Listen to socket events for realtime dashboard updates
  unbinds.push(on('ticket:created', (t) => {
    recentTickets.value.unshift(t);
    if (recentTickets.value.length > 5) recentTickets.value.pop();
    load();
  }));
  unbinds.push(on('ticket:updated', (t) => {
    const idx = recentTickets.value.findIndex((x) => x.id === t.id);
    if (idx !== -1) {
      recentTickets.value[idx] = { ...recentTickets.value[idx], ...t };
    }
  }));
  unbinds.push(on('ticket:claimed', (t) => {
    const idx = recentTickets.value.findIndex((x) => x.id === t.id);
    if (idx !== -1) {
      recentTickets.value[idx] = { ...recentTickets.value[idx], ...t };
    }
    load();
  }));
  unbinds.push(on('ticket:closed', (t) => {
    const idx = recentTickets.value.findIndex((x) => x.id === t.id);
    if (idx !== -1) {
      recentTickets.value[idx] = { ...recentTickets.value[idx], ...t };
    }
    load();
  }));
});

onUnmounted(() => { for (const fn of unbinds) fn(); });

function fmtMin(m) {
  if (!m) return '—';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

// ─── SVG Chart Math Coordinate Calculations ───
const maxOpenedVal = computed(() => Math.max(1, ...chart.value.map(d => d.opened)));
const maxClosedVal = computed(() => Math.max(1, ...chart.value.map(d => d.closed)));
const maxOverall = computed(() => Math.max(maxOpenedVal.value, maxClosedVal.value));

const svgWidth = 800;
const svgHeight = 220;
const paddingLeft = 40;
const paddingRight = 20;
const paddingTop = 20;
const paddingBottom = 30;

const graphWidth = svgWidth - paddingLeft - paddingRight;
const graphHeight = svgHeight - paddingTop - paddingBottom;

const pointsOpened = computed(() => {
  if (!chart.value.length) return [];
  const points = [];
  const stepX = graphWidth / (chart.value.length - 1);
  for (let i = 0; i < chart.value.length; i++) {
    const x = paddingLeft + i * stepX;
    const y = paddingTop + graphHeight - (chart.value[i].opened / maxOverall.value) * graphHeight;
    points.push({ x, y, data: chart.value[i] });
  }
  return points;
});

const pointsClosed = computed(() => {
  if (!chart.value.length) return [];
  const points = [];
  const stepX = graphWidth / (chart.value.length - 1);
  for (let i = 0; i < chart.value.length; i++) {
    const x = paddingLeft + i * stepX;
    const y = paddingTop + graphHeight - (chart.value[i].closed / maxOverall.value) * graphHeight;
    points.push({ x, y, data: chart.value[i] });
  }
  return points;
});

// Construct path lines (Smooth spline interpolation helper)
function getBezierCurve(pts) {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const cpX1 = pts[i].x + (pts[i+1].x - pts[i].x) / 3;
    const cpY1 = pts[i].y;
    const cpX2 = pts[i].x + 2 * (pts[i+1].x - pts[i].x) / 3;
    const cpY2 = pts[i+1].y;
    d += ` C ${cpX1} ${cpY1}, ${cpX2} ${cpY2}, ${pts[i+1].x} ${pts[i+1].y}`;
  }
  return d;
}

const pathOpenedLine = computed(() => getBezierCurve(pointsOpened.value));
const pathClosedLine = computed(() => getBezierCurve(pointsClosed.value));

const pathOpenedArea = computed(() => {
  const linePath = pathOpenedLine.value;
  if (!linePath) return '';
  const pts = pointsOpened.value;
  return `${linePath} L ${pts[pts.length - 1].x} ${paddingTop + graphHeight} L ${pts[0].x} ${paddingTop + graphHeight} Z`;
});

const pathClosedArea = computed(() => {
  const linePath = pathClosedLine.value;
  if (!linePath) return '';
  const pts = pointsClosed.value;
  return `${linePath} L ${pts[pts.length - 1].x} ${paddingTop + graphHeight} L ${pts[0].x} ${paddingTop + graphHeight} Z`;
});

const gridLines = computed(() => {
  const lines = [];
  const intervals = 4;
  for (let i = 0; i <= intervals; i++) {
    const ratio = i / intervals;
    const y = paddingTop + graphHeight * ratio;
    const val = Math.round(maxOverall.value * (1 - ratio));
    lines.push({ y, val });
  }
  return lines;
});

// Tooltip State
const activePoint = ref(null);
function showTooltip(pt, type) {
  activePoint.value = { ...pt, type };
}
function hideTooltip() {
  activePoint.value = null;
}
</script>

<template>
  <section class="dashboard-hero">
    <div>
      <p class="eyebrow">Ticket operations</p>
      <h1>Không gian xử lý ticket gọn hơn.</h1>
      <p>Ưu tiên ticket đang mở, tốc độ phản hồi và hoạt động realtime trong một màn hình.</p>
    </div>
    <div class="hero-metrics">
      <div>
        <span>Đang cần xử lý</span>
        <strong>{{ activeTickets }}</strong>
      </div>
      <div>
        <span>Tỉ lệ đã đóng</span>
        <strong>{{ closeRate }}%</strong>
      </div>
      <div>
        <span>Loại phổ biến</span>
        <strong>{{ topOption }}</strong>
      </div>
    </div>
  </section>

  <div class="metric-grid">
    <div class="metric-card accent-blue">
      <span class="material-symbols-outlined">confirmation_number</span>
      <p>Tổng ticket</p>
      <strong>{{ overview.totalTickets }}</strong>
    </div>
    <div class="metric-card accent-green">
      <span class="material-symbols-outlined">radio_button_checked</span>
      <p>Đang mở</p>
      <strong>{{ overview.openTickets }}</strong>
    </div>
    <div class="metric-card accent-yellow">
      <span class="material-symbols-outlined">pending</span>
      <p>Đang xử lý</p>
      <strong>{{ overview.claimedTickets }}</strong>
    </div>
    <div class="metric-card">
      <span class="material-symbols-outlined">check_circle</span>
      <p>Đã đóng</p>
      <strong>{{ overview.closedTickets }}</strong>
    </div>
    <RouterLink to="/tickets?slaStatus=breached" class="metric-card accent-red" style="text-decoration: none; cursor: pointer;">
      <span class="material-symbols-outlined">verified_user</span>
      <p>Tuân thủ SLA</p>
      <div style="display: flex; align-items: baseline; gap: 6px;">
        <strong>{{ slaData?.summary?.complianceRate ?? 100 }}%</strong>
        <span v-if="(slaData?.summary?.activeBreachedTickets || 0) > 0" class="badge badge-red" style="font-size: 10px; padding: 2px 6px;">
          {{ slaData.summary.activeBreachedTickets }} trễ
        </span>
      </div>
    </RouterLink>
  </div>

  <div class="dashboard-grid">
    <section class="panel panel-large">
      <div class="panel-head">
        <div>
          <p class="eyebrow">14 ngày qua</p>
          <h2>Xu hướng ticket</h2>
        </div>
        <div class="chart-legend">
          <span><i class="legend-blue"></i>Mở</span>
          <span><i class="legend-green"></i>Đóng</span>
        </div>
      </div>

      <div v-if="!chart.length" class="empty">Chưa có dữ liệu thống kê</div>
      <div v-else class="chart-wrap">
        <svg viewBox="0 0 800 220" width="100%" class="chart-svg">
          <defs>
            <linearGradient id="chart-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.24"/>
              <stop offset="100%" stop-color="var(--primary)" stop-opacity="0"/>
            </linearGradient>
            <linearGradient id="chart-grad-secondary" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--success)" stop-opacity="0.18"/>
              <stop offset="100%" stop-color="var(--success)" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <g>
            <line v-for="grid in gridLines" :key="grid.y" :x1="paddingLeft" :y1="grid.y" :x2="svgWidth - paddingRight" :y2="grid.y" class="chart-grid-line" />
            <text v-for="grid in gridLines" :key="'txt-' + grid.y" :x="paddingLeft - 10" :y="grid.y + 4" text-anchor="end" class="chart-axis-text">{{ grid.val }}</text>
          </g>
          <path :d="pathOpenedArea" class="chart-area-grad" />
          <path :d="pathClosedArea" class="chart-area-grad-secondary" />
          <path :d="pathOpenedLine" class="chart-line" />
          <path :d="pathClosedLine" class="chart-line-secondary" />
          <g>
            <circle v-for="pt in pointsOpened" :key="'op-dot-' + pt.data.date" :cx="pt.x" :cy="pt.y" r="4.5" class="chart-dot" @mouseenter="showTooltip(pt, 'open')" @mouseleave="hideTooltip" />
            <circle v-for="pt in pointsClosed" :key="'cl-dot-' + pt.data.date" :cx="pt.x" :cy="pt.y" r="4" class="chart-dot-secondary" @mouseenter="showTooltip(pt, 'close')" @mouseleave="hideTooltip" />
            <text v-for="(pt, idx) in pointsOpened" :key="'date-' + idx" v-show="idx % 2 === 0" :x="pt.x" :y="svgHeight - 10" text-anchor="middle" class="chart-axis-text">{{ pt.data.date.slice(5) }}</text>
          </g>
        </svg>

        <div v-if="activePoint" class="chart-tooltip" :style="{ top: `${activePoint.y - 62}px`, left: `${Math.min(activePoint.x - 64, 660)}px` }">
          <strong>{{ activePoint.data.date }}</strong>
          <span>Mở: {{ activePoint.data.opened }}</span>
          <span>Đóng: {{ activePoint.data.closed }}</span>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">Hiệu suất</p>
          <h2>Thời gian phản hồi</h2>
        </div>
      </div>
      <div class="time-stack">
        <div>
          <span>First response</span>
          <strong>{{ fmtMin(overview.avgFirstResponseMinutes) }}</strong>
          <small>p95 {{ fmtMin(overview.p95FirstResponseMinutes) }}</small>
        </div>
        <div>
          <span>Close time</span>
          <strong>{{ fmtMin(overview.avgCloseTimeMinutes) }}</strong>
          <small>p95 {{ fmtMin(overview.p95CloseTimeMinutes) }}</small>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">Cam kết dịch vụ</p>
          <h2>Sức khỏe SLA</h2>
        </div>
        <RouterLink to="/tickets?slaStatus=breached">
          <span v-if="(slaData?.summary?.activeBreachedTickets || 0) > 0" class="badge badge-red" style="font-size: 11px;">
            🚨 {{ slaData.summary.activeBreachedTickets }} vi phạm
          </span>
          <span v-else class="badge badge-green" style="font-size: 11px;">
            ✓ 100% On-track
          </span>
        </RouterLink>
      </div>

      <div style="padding: 16px;">
        <div style="margin-bottom: 14px;">
          <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px;">
            <span class="muted">Tỉ lệ tuân thủ toàn diện</span>
            <strong :style="{ color: (slaData?.summary?.complianceRate ?? 100) >= 90 ? 'var(--green, #10b981)' : 'var(--red, #ef4444)' }">
              {{ slaData?.summary?.complianceRate ?? 100 }}%
            </strong>
          </div>
          <div style="background: var(--surface-container-high); border-radius: 6px; height: 8px; overflow: hidden;">
            <div
              :style="{
                width: `${slaData?.summary?.complianceRate ?? 100}%`,
                height: '100%',
                background: (slaData?.summary?.complianceRate ?? 100) >= 90 ? 'var(--green, #10b981)' : ((slaData?.summary?.complianceRate ?? 100) >= 75 ? 'var(--yellow, #f59e0b)' : 'var(--red, #ef4444)'),
                transition: 'width 0.4s ease'
              }"
            ></div>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 14px;">
          <div style="background: var(--surface-container-low); padding: 10px; border-radius: var(--r-sm); border: 1px solid var(--outline-variant);">
            <span class="muted text-xs" style="display: block;">Trễ phản hồi</span>
            <strong style="font-size: 16px;" :style="{ color: (slaData?.summary?.responseBreaches || 0) > 0 ? 'var(--red, #ef4444)' : 'inherit' }">
              {{ slaData?.summary?.responseBreaches ?? 0 }}
            </strong>
          </div>
          <div style="background: var(--surface-container-low); padding: 10px; border-radius: var(--r-sm); border: 1px solid var(--outline-variant);">
            <span class="muted text-xs" style="display: block;">Trễ giải quyết</span>
            <strong style="font-size: 16px;" :style="{ color: (slaData?.summary?.resolutionBreaches || 0) > 0 ? 'var(--red, #ef4444)' : 'inherit' }">
              {{ slaData?.summary?.resolutionBreaches ?? 0 }}
            </strong>
          </div>
        </div>

        <RouterLink to="/tickets?slaStatus=breached" style="display: block; text-decoration: none;">
          <StButton variant="ghost" size="sm" style="width: 100%; justify-content: center;">
            <span class="material-symbols-outlined symbol-sm">warning</span>
            Xem {{ slaData?.summary?.activeBreachedTickets || 0 }} ticket đang vi phạm →
          </StButton>
        </RouterLink>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">Staff</p>
          <h2>Leaderboard tháng</h2>
        </div>
      </div>
      <div v-if="!leaderboard.length" class="empty">Chưa có staff hỗ trợ</div>
      <div v-else class="leaderboard">
        <div v-for="(s, index) in leaderboard.slice(0, 5)" :key="s.discordId" class="person-row">
          <span class="rank">{{ index + 1 }}</span>
          <img v-if="s.avatar" :src="s.avatar" alt="" />
          <span v-else class="person-fallback">{{ s.username[0].toUpperCase() }}</span>
          <div>
            <strong>{{ s.username }}</strong>
            <small>{{ s.role }}</small>
          </div>
          <b>{{ s.ticketsClaimed }}</b>
        </div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <div>
          <p class="eyebrow">Phân loại</p>
          <h2>Loại hỗ trợ</h2>
        </div>
      </div>
      <div v-if="!byOption.length" class="empty">Chưa có dữ liệu ticket</div>
      <div v-else class="option-bars">
        <div v-for="o in byOption.slice(0, 6)" :key="o.optionId || o.optionName">
          <div>
            <span>{{ o.emoji || '•' }} {{ o.optionName }}</span>
            <strong>{{ o.count }}</strong>
          </div>
          <i><b :style="{ width: `${(o.count / Math.max(...byOption.map(x => x.count))) * 100}%`, background: o.color || 'var(--primary)' }"></b></i>
        </div>
      </div>
    </section>

    <section class="panel panel-wide">
      <div class="panel-head">
        <div>
          <p class="eyebrow">Realtime</p>
          <h2>Ticket mới nhất</h2>
        </div>
        <RouterLink to="/tickets">
          <StButton variant="ghost" size="sm">Xem tất cả</StButton>
        </RouterLink>
      </div>
      <div v-if="liveLoading" class="empty">Đang kết nối feed...</div>
      <div v-else-if="!recentTickets.length" class="empty">Không có hoạt động nào gần đây</div>
      <div v-else class="ticket-feed">
        <RouterLink v-for="t in recentTickets" :key="t.id" :to="`/tickets/${t.id}`" class="feed-item">
          <strong>#{{ pad4(t.ticketNum) }}</strong>
          <div>
            <span>{{ t.creatorName }}</span>
            <small>{{ t.option?.emoji || '•' }} {{ t.option?.name || 'Option' }}</small>
          </div>
          <span :class="['badge', STATUS_BADGE[t.status]]">{{ STATUS_LABEL[t.status] || t.status }}</span>
          <span :class="['badge', PRIORITY_BADGE[t.priority]]">{{ t.priority || 'normal' }}</span>
        </RouterLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
@keyframes pulse {
  0% { transform: scale(1); opacity: 0.85; }
  50% { transform: scale(1.15); opacity: 1; filter: drop-shadow(0 0 6px var(--primary)); }
  100% { transform: scale(1); opacity: 0.85; }
}

.dashboard-hero {
  min-height: 220px;
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(320px, .7fr);
  gap: 24px;
  align-items: end;
  padding: 34px;
  margin-bottom: 18px;
  border: 1px solid var(--outline-variant);
  border-radius: 18px;
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--primary), transparent 82%), transparent 46%),
    linear-gradient(180deg, var(--surface-container-low), var(--surface-container));
  box-shadow: var(--shadow-md);
  overflow: hidden;
}

.eyebrow {
  margin: 0 0 8px;
  color: var(--primary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}

.dashboard-hero h1 {
  max-width: 720px;
  margin: 0;
  color: var(--on-surface);
  font-size: clamp(32px, 5vw, 58px);
  line-height: 1.02;
  letter-spacing: 0;
}

.dashboard-hero p:not(.eyebrow) {
  max-width: 620px;
  margin: 14px 0 0;
  color: var(--on-surface-variant);
  font-size: 16px;
}

.hero-metrics {
  display: grid;
  gap: 10px;
}

.hero-metrics div,
.metric-card,
.panel {
  border: 1px solid var(--outline-variant);
  background: color-mix(in srgb, var(--surface-container-low), transparent 4%);
  box-shadow: var(--shadow-sm);
}

.hero-metrics div {
  padding: 14px 16px;
  border-radius: 12px;
}

.hero-metrics span,
.time-stack span,
.person-row small,
.feed-item small {
  display: block;
  color: var(--on-surface-variant);
  font-size: 12px;
}

.hero-metrics strong {
  display: block;
  margin-top: 4px;
  overflow: hidden;
  color: var(--on-surface);
  font-size: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 18px;
}

.metric-card {
  min-height: 128px;
  padding: 18px;
  border-radius: 14px;
}

.metric-card .material-symbols-outlined {
  color: var(--on-surface-variant);
}

.metric-card p {
  margin: 18px 0 8px;
  color: var(--on-surface-variant);
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
}

.metric-card strong {
  color: var(--on-surface);
  font-size: 36px;
  line-height: 1;
}

.metric-card.accent-blue strong { color: var(--primary); }
.metric-card.accent-green strong { color: var(--success); }
.metric-card.accent-yellow strong { color: var(--warning); }

.dashboard-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(320px, .6fr);
  gap: 18px;
  align-items: start;
}

.panel {
  border-radius: 14px;
  padding: 22px;
}

.panel-large,
.panel-wide {
  grid-column: span 1;
}

.panel-head {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 18px;
}

.panel h2 {
  margin: 0;
  color: var(--on-surface);
  font-size: 20px;
  letter-spacing: 0;
}

.chart-legend {
  display: flex;
  gap: 14px;
  color: var(--on-surface-variant);
  font-size: 12px;
}

.chart-legend span {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}

.chart-legend i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.legend-blue { background: var(--primary); }
.legend-green { background: var(--success); }

.chart-wrap {
  position: relative;
  min-height: 220px;
}

.chart-tooltip {
  position: absolute;
  display: grid;
  gap: 3px;
  min-width: 120px;
  padding: 9px 11px;
  border: 1px solid var(--outline-variant);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-container), transparent 5%);
  box-shadow: var(--shadow-md);
  color: var(--on-surface);
  font-size: 11px;
  pointer-events: none;
}

.chart-tooltip span {
  color: var(--on-surface-variant);
}

.time-stack {
  display: grid;
  gap: 12px;
}

.time-stack div {
  padding: 16px;
  border-radius: 12px;
  background: var(--surface-container-high);
}

.time-stack strong {
  display: block;
  margin: 6px 0 2px;
  color: var(--on-surface);
  font-size: 30px;
}

.time-stack small {
  color: var(--on-surface-variant);
}

.leaderboard,
.option-bars,
.ticket-feed {
  display: grid;
  gap: 10px;
}

.person-row {
  display: grid;
  grid-template-columns: 26px 34px minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 10px;
  border-radius: 12px;
  background: var(--surface-container);
}

.rank {
  color: var(--on-surface-variant);
  font-weight: 700;
  text-align: center;
}

.person-row img,
.person-fallback {
  width: 34px;
  height: 34px;
  border-radius: 50%;
}

.person-fallback {
  display: grid;
  place-items: center;
  background: var(--primary);
  color: #fff;
  font-weight: 700;
}

.person-row strong {
  display: block;
  overflow: hidden;
  color: var(--on-surface);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.person-row b {
  color: var(--primary);
}

.option-bars > div {
  display: grid;
  gap: 8px;
}

.option-bars div div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  color: var(--on-surface);
  font-size: 13px;
}

.option-bars i {
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-container-high);
}

.option-bars b {
  display: block;
  height: 100%;
  border-radius: inherit;
}

.feed-item {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr) auto auto;
  gap: 12px;
  align-items: center;
  padding: 12px;
  border: 1px solid var(--outline-variant);
  border-radius: 12px;
  background: var(--surface-container);
}

.feed-item:hover {
  border-color: color-mix(in srgb, var(--primary), var(--outline-variant) 50%);
  background: var(--surface-container-low);
}

.feed-item > strong {
  color: var(--primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.feed-item div {
  min-width: 0;
}

.feed-item div span,
.feed-item div small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 1100px) {
  .dashboard-hero,
  .dashboard-grid {
    grid-template-columns: 1fr;
  }

  .metric-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .dashboard-hero,
  .panel {
    padding: 18px;
    border-radius: 14px;
  }

  .dashboard-hero h1 {
    font-size: 34px;
  }

  .metric-grid {
    grid-template-columns: 1fr;
  }

  .panel-head,
  .chart-legend {
    display: grid;
  }

  .feed-item {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}
</style>
