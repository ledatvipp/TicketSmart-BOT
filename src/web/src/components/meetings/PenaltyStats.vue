<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { MeetingsAPI } from '../../api/endpoints';
import { errorMessage, useRequestGuard } from '../../composables/useAsync';
import { formatCurrencyVnd, formatDateTime, formatNumber } from '../../utils/format';
import { avatarUrl, initialOf } from '../../utils/meetingMeta';
import StatCard from '../StatCard.vue';
import StButton from '../StButton.vue';
import EmptyState from '../EmptyState.vue';
import SkeletonBlock from '../SkeletonBlock.vue';

// Tab "Thống kê phạt": chọn tháng/năm, tổng phạt, bảng theo thành viên (mở rộng xem từng lần vi phạm).
const props = defineProps({
  // Tăng giá trị (từ socket) để tải lại âm thầm.
  refreshTick: { type: Number, default: 0 },
});

const guard = useRequestGuard();
const now = new Date();
const period = ref(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
const stats = ref(null);
const loading = ref(true);
const error = ref('');
const expanded = ref(new Set());

const query = computed(() => {
  const [year, month] = period.value.split('-').map(Number);
  return Number.isInteger(year) && Number.isInteger(month) ? { year, month } : null;
});
const users = computed(() => stats.value?.users || []);
const displayName = (user) => user.discordName || user.discordId;

async function load({ silent = false } = {}) {
  if (!query.value) { loading.value = false; return; }
  const token = guard.next();
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const data = await MeetingsAPI.penaltyStats(query.value);
    if (!guard.isCurrent(token)) return;
    stats.value = data;
    expanded.value = new Set();
  } catch (err) {
    if (guard.isCurrent(token)) error.value = errorMessage(err, 'Không tải được thống kê phạt');
  } finally {
    if (guard.isCurrent(token)) loading.value = false;
  }
}

function toggle(discordId) {
  const next = new Set(expanded.value);
  if (next.has(discordId)) next.delete(discordId); else next.add(discordId);
  expanded.value = next;
}

watch(period, () => load());
watch(() => props.refreshTick, () => load({ silent: true }));
onMounted(() => load());
</script>

<template>
  <div class="ps-wrap">
    <div class="filters">
      <label class="ps-month">
        <span class="muted text-sm">Tháng</span>
        <input v-model="period" type="month" aria-label="Chọn tháng thống kê" />
      </label>
    </div>

    <div v-if="error" class="card ops-alert tone-danger" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span class="flex-1">{{ error }}</span>
      <StButton size="sm" @click="load()">Thử lại</StButton>
    </div>

    <div class="stat-grid">
      <StatCard label="Tổng tiền phạt" icon="payments" :loading="loading" :tone="stats?.totalPenalty ? 'danger' : 'ok'" :value="stats ? formatCurrencyVnd(stats.totalPenalty) : '—'" />
      <StatCard label="Số lượt vi phạm" icon="gavel" :loading="loading" :tone="stats?.totalViolations ? 'warn' : 'ok'" :value="stats ? formatNumber(stats.totalViolations) : '—'" />
      <StatCard label="Thành viên vi phạm" icon="group" :loading="loading" :value="stats ? formatNumber(stats.userCount) : '—'" />
    </div>

    <div class="card ops-list-card">
      <SkeletonBlock v-if="loading" :lines="5" :height="40" :gap="12" />
      <EmptyState v-else-if="!users.length" icon="verified" title="Không có vi phạm" description="Chưa ghi nhận khoản phạt nào trong tháng này." />
      <div v-else class="table-wrap" style="border: 0;">
        <table>
          <thead>
            <tr><th>Thành viên</th><th>Số lần</th><th>Tổng phạt</th><th><span class="sr-only">Chi tiết</span></th></tr>
          </thead>
          <tbody>
            <template v-for="user in users" :key="user.discordId">
              <tr>
                <td>
                  <div class="ps-user">
                    <img v-if="avatarUrl(user.discordAvatar)" :src="avatarUrl(user.discordAvatar)" alt="" class="ps-avatar" loading="lazy" referrerpolicy="no-referrer" />
                    <span v-else class="ps-avatar ps-avatar-fallback" aria-hidden="true">{{ initialOf(displayName(user)) }}</span>
                    <div>
                      <strong>{{ displayName(user) }}</strong>
                      <div v-if="user.discordName" class="muted2 text-xs">{{ user.discordId }}</div>
                    </div>
                  </div>
                </td>
                <td><span class="badge badge-orange">{{ user.violationCount }} lần</span></td>
                <td><strong class="ps-money">{{ formatCurrencyVnd(user.totalPenalty) }}</strong></td>
                <td style="text-align: right;">
                  <button class="btn btn-ghost btn-sm" :aria-expanded="expanded.has(user.discordId)" :aria-label="`${expanded.has(user.discordId) ? 'Thu gọn' : 'Xem chi tiết'} vi phạm của ${displayName(user)}`" @click="toggle(user.discordId)">
                    <span class="material-symbols-outlined symbol-sm" aria-hidden="true">{{ expanded.has(user.discordId) ? 'expand_less' : 'expand_more' }}</span>
                  </button>
                </td>
              </tr>
              <tr v-if="expanded.has(user.discordId)" class="ps-records-row">
                <td colspan="4">
                  <ul class="ops-list">
                    <li v-for="(rec, i) in user.records" :key="`${rec.meetingId}-${i}`" class="ops-list-item">
                      <div class="flex-1">
                        <strong>{{ rec.meetingTitle || 'Cuộc họp đã xóa' }}</strong>
                        <div class="muted text-xs">{{ rec.scheduledAt ? formatDateTime(rec.scheduledAt) : '—' }}</div>
                        <div v-if="rec.penaltyReason" class="text-sm">{{ rec.penaltyReason }}</div>
                        <div v-if="rec.adminNote" class="muted text-xs">Ghi chú: {{ rec.adminNote }}</div>
                      </div>
                      <span class="badge badge-red">{{ formatCurrencyVnd(rec.penaltyAmount) }}</span>
                    </li>
                  </ul>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ps-wrap { display: grid; gap: 18px; }
.ps-wrap .filters, .ps-wrap .stat-grid { margin-bottom: 0; }
.ps-month { display: inline-flex; align-items: center; gap: 8px; }
.ps-user { display: flex; align-items: center; gap: 10px; }
.ps-avatar { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; border: 1px solid var(--outline-variant); flex-shrink: 0; }
.ps-avatar-fallback { display: grid; place-items: center; background: var(--primary-container); color: var(--on-primary); font-weight: 700; font-size: 13px; }
.ps-money { color: var(--error); }
.ps-records-row td { background: var(--surface-container); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
