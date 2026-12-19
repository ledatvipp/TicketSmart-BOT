<script setup>
// Bảng xếp hạng Level Chat: huy chương top 3, avatar/tên, bậc danh hiệu, XP, tiến độ lên cấp.
import { formatNumber, formatRelative } from '../../utils/format';
import { MEDAL_COLORS, levelProgressPercent, tierForLevel } from '../../utils/chatLevel';

defineProps({
  rows: { type: Array, default: () => [] },
  period: { type: String, default: 'all' },
});

function displayName(row) {
  return row.member?.displayName || row.member?.username || `Thành viên …${String(row.userId).slice(-4)}`;
}
</script>

<template>
  <div class="table-wrap">
    <table class="lb-table">
      <thead>
        <tr>
          <th scope="col" class="lb-rank">#</th>
          <th scope="col">Thành viên</th>
          <th scope="col">Bậc</th>
          <th scope="col" class="lb-num">Cấp</th>
          <th scope="col" class="lb-progress-col">Tiến độ</th>
          <th scope="col" class="lb-num">{{ period === 'week' ? 'XP Tuần' : 'Tổng XP' }}</th>
          <th scope="col">Hoạt động</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.userId">
          <td class="lb-rank">
            <span
              v-if="row.position <= 3"
              class="lb-medal"
              :style="{ background: MEDAL_COLORS[row.position] }"
              :aria-label="`Hạng ${row.position}`"
            >{{ row.position }}</span>
            <span v-else class="muted">{{ row.position }}</span>
          </td>
          <td>
            <div class="lb-member">
              <img v-if="row.member?.avatarUrl" :src="row.member.avatarUrl" alt="" width="32" height="32" loading="lazy" referrerpolicy="no-referrer" class="lb-avatar" />
              <span v-else class="lb-avatar lb-avatar-fallback" aria-hidden="true">{{ displayName(row).slice(0, 1).toUpperCase() }}</span>
              <div class="lb-names">
                <strong>{{ displayName(row) }}</strong>
                <span class="muted2 lb-id">{{ row.userId }}</span>
              </div>
            </div>
          </td>
          <td>
            <span class="lb-tier" :style="{ '--tier': tierForLevel(row.level).color }">{{ tierForLevel(row.level).name }}</span>
          </td>
          <td class="lb-num"><strong>{{ row.level }}</strong></td>
          <td class="lb-progress-col">
            <div class="lb-progress" role="progressbar" :aria-valuenow="levelProgressPercent(row)" aria-valuemin="0" aria-valuemax="100">
              <span :style="{ width: levelProgressPercent(row) + '%', background: tierForLevel(row.level).color }"></span>
            </div>
            <span class="muted2 lb-progress-text">{{ formatNumber(row.experience) }} / {{ formatNumber(row.experienceForNextLevel) }}</span>
          </td>
          <td class="lb-num">{{ period === 'week' ? `+${formatNumber(row.weeklyExperience || 0)} XP` : formatNumber(row.totalExperience) }}</td>
          <td class="muted">{{ row.lastAwardedAt ? formatRelative(row.lastAwardedAt) : '—' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.lb-table { width: 100%; }
.lb-rank { width: 56px; text-align: center; }
.lb-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.lb-medal { display: inline-grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; color: #1d1d1f; font-weight: 800; font-size: 13px; box-shadow: 0 0 0 3px color-mix(in srgb, currentColor, transparent 100%); }
.lb-member { display: flex; align-items: center; gap: 10px; min-width: 0; }
.lb-avatar { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; flex: none; background: var(--surface-container-high); }
.lb-avatar-fallback { display: grid; place-items: center; font-weight: 700; font-size: 13px; color: var(--on-surface-variant); }
.lb-names { display: grid; min-width: 0; }
.lb-names strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
.lb-id { font-size: 11px; }
.lb-tier { display: inline-block; padding: 2px 10px; border-radius: 99px; font-size: 12px; font-weight: 700; color: var(--tier); background: color-mix(in srgb, var(--tier), transparent 84%); border: 1px solid color-mix(in srgb, var(--tier), transparent 60%); }
.lb-progress-col { min-width: 160px; }
.lb-progress { height: 6px; border-radius: 99px; background: var(--surface-container-high); overflow: hidden; }
.lb-progress span { display: block; height: 100%; border-radius: 99px; transition: width .3s ease; }
.lb-progress-text { font-size: 11px; }
</style>
