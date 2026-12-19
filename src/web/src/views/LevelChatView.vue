<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ChatLevelsAPI } from '../api/endpoints';
import { useToast } from '../stores/toast';
import { errorMessage, useRequestGuard } from '../composables/useAsync';
import { formatNumber } from '../utils/format';
import { GRANT_STATUS_FILTERS } from '../utils/chatLevel';
import StButton from '../components/StButton.vue';
import Tabs from '../components/Tabs.vue';
import StatCard from '../components/StatCard.vue';
import EmptyState from '../components/EmptyState.vue';
import SkeletonBlock from '../components/SkeletonBlock.vue';
import LevelTierBar from '../components/levels/LevelTierBar.vue';
import LevelSetupPanel from '../components/levels/LevelSetupPanel.vue';
import LevelLeaderboard from '../components/levels/LevelLeaderboard.vue';
import LevelGrantsTable from '../components/levels/LevelGrantsTable.vue';

const AUTO_REFRESH_MS = 60_000;
const TABS = [
  { value: 'leaderboard', label: 'Bảng xếp hạng', icon: 'leaderboard' },
  { value: 'grants', label: 'Phần thưởng', icon: 'redeem' },
];
const LIMITS = [10, 25, 50, 100];

const toast = useToast();
const overviewGuard = useRequestGuard();
const setupGuard = useRequestGuard();
const boardGuard = useRequestGuard();
const grantsGuard = useRequestGuard();

const tab = ref('leaderboard');
const overview = ref(null);
const overviewLoading = ref(true);
const overviewError = ref('');
const setup = ref(null);
const setupLoading = ref(true);
const setupError = ref('');

const limit = ref(25);
const period = ref('all');
const board = ref([]);
const boardLoading = ref(true);
const boardError = ref('');

const grantStatus = ref('');
const grants = ref([]);
const grantsLoading = ref(false);
const grantsLoaded = ref(false);
const grantsError = ref('');
const retryingId = ref('');

const activeShare = computed(() => {
  const o = overview.value;
  return o?.members ? Math.round((o.active7d / o.members) * 100) : 0;
});

const happyHourSub = computed(() => {
  const hh = overview.value?.happyHour;
  if (!hh) return 'Đã từng được cộng XP';
  if (hh.active) return `🔥 Giờ Vàng x${hh.multiplier} đang bật (còn ${hh.minutesRemaining}p)`;
  if (hh.enabled) return `⏰ Giờ Vàng ${hh.startHour}:00–${hh.endHour}:00 (x${hh.multiplier})`;
  return 'Đã từng được cộng XP';
});

async function loadOverview() {
  const token = overviewGuard.next();
  overviewError.value = '';
  try {
    const data = await ChatLevelsAPI.overview();
    if (overviewGuard.isCurrent(token)) overview.value = data;
  } catch (err) {
    if (overviewGuard.isCurrent(token)) overviewError.value = errorMessage(err, 'Không tải được tổng quan Level Chat');
  } finally {
    if (overviewGuard.isCurrent(token)) overviewLoading.value = false;
  }
}

async function loadSetup() {
  const token = setupGuard.next();
  setupError.value = '';
  try {
    const data = await ChatLevelsAPI.setupStatus();
    if (setupGuard.isCurrent(token)) setup.value = data;
  } catch (err) {
    if (setupGuard.isCurrent(token)) setupError.value = errorMessage(err, 'Không tải được trạng thái thiết lập');
  } finally {
    if (setupGuard.isCurrent(token)) setupLoading.value = false;
  }
}

async function loadBoard({ silent = false } = {}) {
  const token = boardGuard.next();
  if (!silent) boardLoading.value = true;
  boardError.value = '';
  try {
    const data = await ChatLevelsAPI.leaderboard({ limit: limit.value, period: period.value });
    if (boardGuard.isCurrent(token)) board.value = data;
  } catch (err) {
    if (boardGuard.isCurrent(token)) boardError.value = errorMessage(err, 'Không tải được bảng xếp hạng');
  } finally {
    if (boardGuard.isCurrent(token)) boardLoading.value = false;
  }
}

async function loadGrants() {
  const token = grantsGuard.next();
  grantsLoading.value = true;
  grantsError.value = '';
  try {
    const data = await ChatLevelsAPI.grants({ limit: 100, ...(grantStatus.value ? { status: grantStatus.value } : {}) });
    if (grantsGuard.isCurrent(token)) { grants.value = data; grantsLoaded.value = true; }
  } catch (err) {
    if (grantsGuard.isCurrent(token)) grantsError.value = errorMessage(err, 'Không tải được danh sách phần thưởng');
  } finally {
    if (grantsGuard.isCurrent(token)) grantsLoading.value = false;
  }
}

async function retryGrant(grant) {
  if (retryingId.value) return;
  retryingId.value = grant.id;
  try {
    await ChatLevelsAPI.retryGrant(grant.id);
    toast.success('Đã xếp lại phần thưởng để giao lần nữa');
    await Promise.all([loadGrants(), loadSetup()]);
  } catch (err) {
    toast.error(errorMessage(err, 'Không thể thử lại phần thưởng này'));
  } finally {
    retryingId.value = '';
  }
}

function refreshAll({ silent = false } = {}) {
  void loadOverview();
  void loadSetup();
  void loadBoard({ silent });
  if (tab.value === 'grants') void loadGrants();
}

watch([limit, period], () => loadBoard());
watch(grantStatus, () => loadGrants());
watch(tab, (value) => { if (value === 'grants' && !grantsLoaded.value) void loadGrants(); });

let timer = null;
onMounted(() => {
  refreshAll();
  // Level Chat chưa có socket event → làm mới nhẹ nhàng, chỉ khi tab trình duyệt đang hiển thị.
  timer = setInterval(() => { if (!document.hidden) refreshAll({ silent: true }); }, AUTO_REFRESH_MS);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <section class="ops-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Level Chat</h1>
        <p class="page-sub">Bảng xếp hạng, phân bố bậc danh hiệu và phần thưởng quay · tự làm mới mỗi phút</p>
      </div>
      <StButton variant="ghost" @click="refreshAll()">
        <span class="material-symbols-outlined symbol-sm" aria-hidden="true">refresh</span> Làm mới
      </StButton>
    </div>

    <div v-if="overviewError" class="card ops-alert tone-danger" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span class="flex-1">{{ overviewError }}</span>
      <StButton size="sm" @click="loadOverview">Thử lại</StButton>
    </div>

    <div class="stat-grid">
      <StatCard label="Thành viên có XP" icon="groups" :loading="overviewLoading" :value="formatNumber(overview?.members)" :sub="happyHourSub" />
      <StatCard label="Hoạt động 7 ngày" icon="bolt" tone="ok" :loading="overviewLoading" :value="formatNumber(overview?.active7d)" :sub="`${activeShare}% thành viên · ${formatNumber(overview?.active24h)} trong 24 giờ`" />
      <StatCard label="Tổng XP tích lũy" icon="auto_awesome" :loading="overviewLoading" :value="formatNumber(overview?.totalExperience)" />
      <StatCard label="Cấp cao nhất" icon="military_tech" tone="warn" :loading="overviewLoading" :value="overview ? `Lv ${overview.highestLevel}` : '—'" />
    </div>

    <div class="lv-grid">
      <LevelTierBar :tiers="overview?.tiers || []" :loading="overviewLoading" />
      <LevelSetupPanel :status="setup" :loading="setupLoading" :error="setupError" @retry="loadSetup" />
    </div>

    <Tabs v-model="tab" :tabs="TABS" class="ops-tabs" />

    <template v-if="tab === 'leaderboard'">
      <div class="filters lv-filters">
        <label class="muted lv-label" for="lv-period">Kỳ</label>
        <select id="lv-period" v-model="period">
          <option value="all">Tổng tích lũy</option>
          <option value="week">Tuần này (7 ngày)</option>
        </select>
        <label class="muted lv-label" for="lv-limit">Hiển thị</label>
        <select id="lv-limit" v-model.number="limit">
          <option v-for="n in LIMITS" :key="n" :value="n">Top {{ n }}</option>
        </select>
      </div>

      <div v-if="boardError" class="card ops-alert tone-danger" role="alert">
        <span class="material-symbols-outlined" aria-hidden="true">error</span>
        <span class="flex-1">{{ boardError }}</span>
        <StButton size="sm" @click="loadBoard()">Thử lại</StButton>
      </div>
      <div v-else-if="boardLoading" class="card" aria-busy="true"><SkeletonBlock :lines="8" :height="18" :gap="14" /></div>
      <div v-else-if="!board.length" class="card">
        <EmptyState icon="leaderboard" title="Chưa có dữ liệu xếp hạng" description="Khi thành viên chat trong các kênh được phép, bảng xếp hạng sẽ xuất hiện ở đây." />
      </div>
      <LevelLeaderboard v-else :rows="board" :period="period" />
    </template>

    <template v-else>
      <div class="filters lv-filters">
        <select v-model="grantStatus" aria-label="Lọc theo trạng thái phần thưởng">
          <option v-for="opt in GRANT_STATUS_FILTERS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
      </div>

      <div v-if="grantsError" class="card ops-alert tone-danger" role="alert">
        <span class="material-symbols-outlined" aria-hidden="true">error</span>
        <span class="flex-1">{{ grantsError }}</span>
        <StButton size="sm" @click="loadGrants">Thử lại</StButton>
      </div>
      <div v-else-if="grantsLoading && !grantsLoaded" class="card" aria-busy="true"><SkeletonBlock :lines="6" :height="18" :gap="14" /></div>
      <div v-else-if="!grants.length" class="card">
        <EmptyState icon="redeem" title="Chưa có phần thưởng nào" description="Phần thưởng quay được tạo khi thành viên đạt các mốc cấp độ cấu hình." />
      </div>
      <LevelGrantsTable v-else :rows="grants" :retrying-id="retryingId" @retry="retryGrant" />
    </template>
  </section>
</template>

<style scoped>
.lv-grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 14px; align-items: start; }
.lv-filters { margin-bottom: 0; align-items: center; }
.lv-label { font-size: 13px; }
@media (max-width: 900px) { .lv-grid { grid-template-columns: 1fr; } }
</style>
