<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { StaffAPI } from '../api/endpoints';
import { useToast } from '../stores/toast';
import { useAuth } from '../stores/auth';
import { on } from '../socket';
import StButton from '../components/StButton.vue';
import StatCard from '../components/StatCard.vue';
import StatusBadge from '../components/StatusBadge.vue';
import Modal from '../components/Modal.vue';

const router = useRouter();
const toast = useToast();
const auth = useAuth();

const staffList = ref([]);
const metrics = ref([]);
const loading = ref(true);
const selectedRange = ref('30d');
const searchStaff = ref('');
const filterRole = ref('');
const filterShift = ref('');
const viewMode = ref('cards'); // 'cards' | 'table'

// Modal state for adding staff
const adding = ref(false);
const form = ref({ discordId: '', username: '', role: 'MOD' });

async function loadData() {
  loading.value = true;
  try {
    const [staffData, metricsData] = await Promise.all([
      StaffAPI.list().catch(() => []),
      StaffAPI.metrics({ range: selectedRange.value }).catch(() => []),
    ]);
    staffList.value = Array.isArray(staffData) ? staffData : [];
    metrics.value = Array.isArray(metricsData) ? metricsData : [];
  } catch (err) {
    toast.error('Lỗi khi tải dữ liệu staff command center');
  } finally {
    loading.value = false;
  }
}

const combinedStaff = computed(() => {
  const metricsMap = new Map((metrics.value || []).map((m) => [m.discordId, m]));
  return (staffList.value || []).map((s) => {
    const m = metricsMap.get(s.discordId) || {};
    return {
      ...s,
      activeTickets: m.activeTickets ?? 0,
      closedTickets: m.closedTickets ?? (s.stats?.closed ?? 0),
      avgResponseMinutes: m.avgResponseTimeMinutes ?? 0,
      avgResolutionMinutes: m.avgResolutionTimeMinutes ?? 0,
      slaComplianceRate: m.slaComplianceRate ?? 100,
      shiftStatus: m.shiftStatus || 'offline',
    };
  });
});

const filteredStaff = computed(() => {
  return combinedStaff.value.filter((s) => {
    if (searchStaff.value) {
      const q = searchStaff.value.toLowerCase().trim();
      const match = s.username?.toLowerCase().includes(q) || s.discordId?.includes(q);
      if (!match) return false;
    }
    if (filterRole.value && s.role !== filterRole.value) return false;
    if (filterShift.value && s.shiftStatus !== filterShift.value) return false;
    return true;
  });
});

const summaryStats = computed(() => {
  const list = combinedStaff.value;
  const onShiftCount = list.filter((s) => s.shiftStatus === 'active' || s.shiftStatus === 'busy').length;
  const totalActiveTickets = list.reduce((sum, s) => sum + s.activeTickets, 0);
  const totalCompliance = list.length
    ? Math.round(list.reduce((sum, s) => sum + s.slaComplianceRate, 0) / list.length * 10) / 10
    : 100;
  const overloadedCount = list.filter((s) => s.activeTickets >= 5).length;

  return {
    totalStaff: list.length,
    onShiftCount,
    totalActiveTickets,
    totalCompliance,
    overloadedCount,
  };
});

async function addStaff() {
  if (!form.value.discordId || !form.value.username) {
    toast.error('Vui lòng nhập Discord ID và Username');
    return;
  }
  try {
    await StaffAPI.add(form.value);
    toast.success('Đã thêm staff thành công');
    adding.value = false;
    form.value = { discordId: '', username: '', role: 'MOD' };
    await loadData();
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi thêm staff');
  }
}

async function removeStaff(s) {
  if (s.discordId === auth.user?.discordId) {
    toast.error('Không thể xóa chính mình');
    return;
  }
  if (!confirm(`Bạn có chắc muốn xóa staff ${s.username}?`)) return;
  try {
    await StaffAPI.remove(s.discordId);
    toast.success('Đã xóa staff');
    await loadData();
  } catch (e) {
    toast.error(e.response?.data?.message || 'Lỗi khi xóa staff');
  }
}

function viewStaffTickets(s) {
  router.push({ path: '/tickets', query: { staff: s.discordId } });
}

// Socket listeners for real-time reactivity
const unbinds = [];
onMounted(() => {
  loadData();
  unbinds.push(on('staff:added', loadData));
  unbinds.push(on('staff:updated', loadData));
  unbinds.push(on('staff:removed', loadData));
  unbinds.push(on('ticket:claimed', loadData));
  unbinds.push(on('ticket:closed', loadData));
  unbinds.push(on('ticket:updated', loadData));
  unbinds.push(on('ticket:moved', loadData));
});

onUnmounted(() => {
  for (const fn of unbinds) fn();
});
</script>

<template>
  <div class="staff-command-center">
    <!-- Page Header -->
    <div class="page-header flex justify-between items-center mb-6">
      <div>
        <h1 class="page-title flex items-center gap-2">
          <span class="material-symbols-outlined text-primary">badge</span>
          Staff Command Center
        </h1>
        <p class="page-sub">
          Điều phối khối lượng công việc, giám sát ca trực và bảng điểm hiệu suất thời gian thực
        </p>
      </div>

      <div class="flex items-center gap-3">
        <!-- Range Selector -->
        <select v-model="selectedRange" class="filter-select" @change="loadData">
          <option value="7d">7 ngày qua</option>
          <option value="30d">30 ngày qua</option>
          <option value="90d">90 ngày qua</option>
          <option value="all">Tất cả thời gian</option>
        </select>

        <!-- View Mode Switch -->
        <div class="mode-switch-group">
          <button
            :class="['mode-btn', viewMode === 'cards' && 'active']"
            title="Dạng thẻ tải công việc"
            @click="viewMode = 'cards'"
          >
            <span class="material-symbols-outlined symbol-sm">grid_view</span>
          </button>
          <button
            :class="['mode-btn', viewMode === 'table' && 'active']"
            title="Dạng bảng điểm"
            @click="viewMode = 'table'"
          >
            <span class="material-symbols-outlined symbol-sm">table_rows</span>
          </button>
        </div>

        <StButton v-if="auth.isAdmin" variant="primary" @click="adding = true">
          <span class="material-symbols-outlined symbol-sm">person_add</span>
          Thêm staff
        </StButton>
      </div>
    </div>

    <!-- 1. Hero KPI Cards -->
    <div class="stats-grid mb-6">
      <StatCard
        label="Nhân sự trong ca"
        :value="`${summaryStats.onShiftCount} / ${summaryStats.totalStaff}`"
        sub="Đang trực realtime"
        icon="person_check"
        tone="ok"
        :loading="loading"
      />
      <StatCard
        label="Tickets đang xử lý"
        :value="summaryStats.totalActiveTickets"
        sub="Tổng tải mở trên hệ thống"
        icon="confirmation_number"
        tone="neutral"
        :loading="loading"
      />
      <StatCard
        label="Tuân thủ SLA đội ngũ"
        :value="`${summaryStats.totalCompliance}%`"
        sub="Tỷ lệ đạt chuẩn xử lý"
        icon="speed"
        :tone="summaryStats.totalCompliance >= 90 ? 'ok' : 'warn'"
        :loading="loading"
      />
      <StatCard
        label="Cảnh báo quá tải"
        :value="summaryStats.overloadedCount"
        sub="Staff có ≥ 5 tickets active"
        icon="warning"
        :tone="summaryStats.overloadedCount > 0 ? 'danger' : 'ok'"
        :loading="loading"
      />
    </div>

    <!-- Filter & Search Toolbar -->
    <div class="card toolbar-card mb-6">
      <div class="flex gap-3 items-center flex-wrap">
        <div class="search-input-wrap flex-1">
          <span class="material-symbols-outlined search-icon">search</span>
          <input
            v-model="searchStaff"
            placeholder="Tìm theo username hoặc Discord ID..."
            class="search-input"
          />
        </div>

        <select v-model="filterRole" class="filter-select">
          <option value="">Tất cả vai trò</option>
          <option value="ADMIN">ADMIN</option>
          <option value="MOD">MOD</option>
        </select>

        <select v-model="filterShift" class="filter-select">
          <option value="">Tất cả ca trực</option>
          <option value="active">Đang trực</option>
          <option value="busy">Đang bận</option>
          <option value="offline">Ngoại tuyến</option>
        </select>
      </div>
    </div>

    <!-- 2. Workload Dispatcher Grid (Cards Mode) -->
    <div v-if="viewMode === 'cards'" class="workload-grid">
      <div
        v-for="s in filteredStaff"
        :key="s.discordId"
        class="card workload-card"
        :class="{ 'card-overloaded': s.activeTickets >= 5 }"
      >
        <div class="flex justify-between items-start mb-3">
          <div class="flex items-center gap-3">
            <img
              v-if="s.avatar"
              :src="s.avatar"
              class="staff-avatar"
            />
            <div v-else class="staff-avatar-placeholder">
              {{ (s.username || '?')[0].toUpperCase() }}
            </div>
            <div>
              <div class="flex items-center gap-2">
                <strong class="staff-name">{{ s.username }}</strong>
                <span :class="['badge', s.role === 'ADMIN' ? 'badge-brand' : 'badge-gray']">
                  {{ s.role }}
                </span>
              </div>
              <code class="muted text-xs">{{ s.discordId }}</code>
            </div>
          </div>

          <!-- Shift Status Badge -->
          <StatusBadge
            v-if="s.shiftStatus === 'active'"
            status="online"
            label="Đang trực"
          />
          <StatusBadge
            v-else-if="s.shiftStatus === 'busy'"
            status="warn"
            label="Đang bận"
          />
          <StatusBadge
            v-else
            status="offline"
            label="Ngoại tuyến"
          />
        </div>

        <!-- Capacity Progress Bar -->
        <div class="capacity-section mb-3">
          <div class="flex justify-between text-xs mb-1">
            <span class="muted">Khối lượng active:</span>
            <span class="font-bold" :class="s.activeTickets >= 5 ? 'text-danger' : 'text-primary'">
              {{ s.activeTickets }} tickets
              <span v-if="s.activeTickets >= 5" class="overload-pill">Quá tải</span>
            </span>
          </div>
          <div class="capacity-bar-track">
            <div
              class="capacity-bar-fill"
              :style="{
                width: Math.min(100, (s.activeTickets / 6) * 100) + '%',
                background: s.activeTickets >= 5 ? 'var(--color-danger, #ed4245)' : (s.activeTickets >= 3 ? 'var(--color-warning, #fee75c)' : 'var(--color-success, #57f287)')
              }"
            ></div>
          </div>
        </div>

        <!-- Metrics Grid -->
        <div class="card-metrics-grid mb-4">
          <div class="metric-item">
            <span class="muted text-xs">Đã xử lý ({{ selectedRange }})</span>
            <span class="metric-val">{{ s.closedTickets }}</span>
          </div>
          <div class="metric-item">
            <span class="muted text-xs">Tuân thủ SLA</span>
            <span class="metric-val" :class="s.slaComplianceRate >= 90 ? 'text-success' : 'text-warning'">
              {{ s.slaComplianceRate }}%
            </span>
          </div>
          <div class="metric-item">
            <span class="muted text-xs">Phản hồi TB</span>
            <span class="metric-val">{{ s.avgResponseMinutes }}m</span>
          </div>
          <div class="metric-item">
            <span class="muted text-xs">Giải quyết TB</span>
            <span class="metric-val">{{ s.avgResolutionMinutes }}m</span>
          </div>
        </div>

        <!-- Card Footer Actions -->
        <div class="flex justify-between items-center pt-2 border-t">
          <StButton variant="ghost" size="sm" @click="viewStaffTickets(s)">
            <span class="material-symbols-outlined symbol-sm">visibility</span>
            Xem tickets
          </StButton>

          <StButton
            v-if="auth.isAdmin && s.discordId !== auth.user?.discordId"
            variant="danger"
            size="sm"
            @click="removeStaff(s)"
          >
            Xóa
          </StButton>
        </div>
      </div>

      <div v-if="!filteredStaff.length && !loading" class="empty-state-box col-span-full">
        <span class="material-symbols-outlined symbol-lg muted">person_off</span>
        <p class="muted">Không tìm thấy staff nào phù hợp với bộ lọc</p>
      </div>
    </div>

    <!-- 3. Metrics Scorecard Table (Table Mode) -->
    <div v-else class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Staff</th>
            <th>Vai trò</th>
            <th>Ca trực</th>
            <th>Đang xử lý</th>
            <th>Đã đóng</th>
            <th>Phản hồi TB</th>
            <th>Giải quyết TB</th>
            <th>Tuân thủ SLA</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!filteredStaff.length && !loading">
            <td colspan="9" class="empty">Chưa có staff nào phù hợp</td>
          </tr>
          <tr v-for="s in filteredStaff" :key="s.discordId">
            <td>
              <div class="flex gap-2 items-center">
                <img
                  v-if="s.avatar"
                  :src="s.avatar"
                  class="staff-avatar-sm"
                />
                <div v-else class="staff-avatar-sm-placeholder">
                  {{ (s.username || '?')[0].toUpperCase() }}
                </div>
                <div>
                  <strong>{{ s.username }}</strong>
                  <div class="text-xs muted">{{ s.discordId }}</div>
                </div>
              </div>
            </td>
            <td>
              <span :class="['badge', s.role === 'ADMIN' ? 'badge-brand' : 'badge-gray']">
                {{ s.role }}
              </span>
            </td>
            <td>
              <StatusBadge
                v-if="s.shiftStatus === 'active'"
                status="online"
                label="Đang trực"
              />
              <StatusBadge
                v-else-if="s.shiftStatus === 'busy'"
                status="warn"
                label="Đang bận"
              />
              <StatusBadge
                v-else
                status="offline"
                label="Ngoại tuyến"
              />
            </td>
            <td>
              <span class="font-bold" :class="s.activeTickets >= 5 ? 'text-danger' : ''">
                {{ s.activeTickets }}
              </span>
            </td>
            <td>{{ s.closedTickets }}</td>
            <td class="font-mono text-sm">{{ s.avgResponseMinutes }}m</td>
            <td class="font-mono text-sm">{{ s.avgResolutionMinutes }}m</td>
            <td>
              <div class="flex items-center gap-2">
                <div class="table-progress-bar">
                  <div
                    class="table-progress-fill"
                    :style="{
                      width: s.slaComplianceRate + '%',
                      background: s.slaComplianceRate >= 90 ? 'var(--color-success, #57f287)' : 'var(--color-warning, #fee75c)'
                    }"
                  ></div>
                </div>
                <span class="text-xs font-bold">{{ s.slaComplianceRate }}%</span>
              </div>
            </td>
            <td>
              <div class="flex gap-1 justify-end">
                <StButton variant="ghost" size="sm" @click="viewStaffTickets(s)" title="Xem tickets">
                  <span class="material-symbols-outlined symbol-sm">visibility</span>
                </StButton>
                <StButton
                  v-if="auth.isAdmin && s.discordId !== auth.user?.discordId"
                  variant="danger"
                  size="sm"
                  @click="removeStaff(s)"
                  title="Xóa staff"
                >
                  Xóa
                </StButton>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Modal: Thêm staff -->
    <Modal v-model="adding" size="md">
      <template #title>👤 Thêm staff vào Command Center</template>
      <div class="form-row">
        <label>Discord ID</label>
        <input v-model="form.discordId" placeholder="VD: 1234567890123456789" />
      </div>
      <div class="form-row">
        <label>Username</label>
        <input v-model="form.username" placeholder="Tên hiển thị của staff..." />
      </div>
      <div class="form-row">
        <label>Vai trò hệ thống</label>
        <select v-model="form.role">
          <option value="MOD">MOD — Quản lý & hỗ trợ ticket</option>
          <option value="ADMIN">ADMIN — Toàn quyền Command Center</option>
        </select>
      </div>
      <template #actions="{ close }">
        <StButton variant="ghost" @click="close">Hủy</StButton>
        <StButton variant="primary" @click="addStaff">Thêm staff</StButton>
      </template>
    </Modal>
  </div>
</template>

<style scoped>
.staff-command-center {
  padding-bottom: 3rem;
}

.mode-switch-group {
  display: flex;
  background: var(--bg-2, #18191c);
  border: 1px solid var(--border-color, #2e3035);
  border-radius: 8px;
  overflow: hidden;
}

.mode-btn {
  background: none;
  border: none;
  padding: 6px 10px;
  color: var(--muted-color, #949ba4);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: all 0.2s ease;
}

.mode-btn.active {
  background: var(--primary, #5865f2);
  color: #fff;
}

.search-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 10px;
  color: var(--muted-color, #949ba4);
  font-size: 18px;
}

.search-input {
  width: 100%;
  padding: 8px 12px 8px 36px;
  background: var(--bg-2, #18191c);
  border: 1px solid var(--border-color, #2e3035);
  border-radius: 8px;
  color: inherit;
}

.filter-select {
  padding: 8px 12px;
  background: var(--bg-2, #18191c);
  border: 1px solid var(--border-color, #2e3035);
  border-radius: 8px;
  color: inherit;
}

.workload-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 16px;
}

.workload-card {
  padding: 16px;
  border: 1px solid var(--border-color, #2e3035);
  border-radius: 12px;
  background: var(--surface, #2b2d31);
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}

.workload-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
}

.card-overloaded {
  border-color: var(--color-danger, #ed4245);
}

.staff-avatar {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  object-fit: cover;
}

.staff-avatar-placeholder {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: var(--bg-3, #313338);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 18px;
  color: var(--primary, #5865f2);
}

.staff-avatar-sm {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  object-fit: cover;
}

.staff-avatar-sm-placeholder {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--bg-3, #313338);
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 12px;
}

.capacity-bar-track {
  width: 100%;
  height: 6px;
  background: var(--bg-1, #1e1f22);
  border-radius: 3px;
  overflow: hidden;
}

.capacity-bar-fill {
  height: 100%;
  border-radius: 3px;
  transition: width 0.3s ease;
}

.card-metrics-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  background: var(--bg-2, #18191c);
  padding: 10px;
  border-radius: 8px;
}

.metric-item {
  display: flex;
  flex-direction: column;
}

.metric-val {
  font-weight: 700;
  font-size: 14px;
}

.overload-pill {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-danger, #ed4245);
  color: #fff;
  margin-left: 4px;
}

.table-progress-bar {
  width: 60px;
  height: 6px;
  background: var(--bg-1, #1e1f22);
  border-radius: 3px;
  overflow: hidden;
}

.table-progress-fill {
  height: 100%;
  border-radius: 3px;
}

.empty-state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 48px;
  text-align: center;
}
</style>
