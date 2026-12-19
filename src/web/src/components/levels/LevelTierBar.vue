<script setup>
// Phân bố thành viên theo bậc danh hiệu: thanh xếp chồng + chú thích.
import { computed } from 'vue';
import { formatNumber } from '../../utils/format';
import { RANK_TIERS } from '../../utils/chatLevel';

const props = defineProps({
  tiers: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
});

// Ưu tiên màu/tên từ UI để không lệ thuộc backend trả thêm trường.
const rows = computed(() => RANK_TIERS.map((tier) => ({
  ...tier,
  count: Number(props.tiers.find((t) => t.key === tier.key)?.count) || 0,
})));
const total = computed(() => rows.value.reduce((sum, row) => sum + row.count, 0));
</script>

<template>
  <div class="card lt-card">
    <h3 class="lt-title">Phân bố bậc danh hiệu</h3>
    <div v-if="loading" class="skeleton" style="height: 14px; border-radius: 99px;"></div>
    <template v-else>
      <div v-if="total" class="lt-bar" role="img" :aria-label="`Phân bố ${total} thành viên theo bậc`">
        <span
          v-for="row in rows.filter((r) => r.count)"
          :key="row.key"
          class="lt-seg"
          :style="{ flexGrow: row.count, background: row.color }"
          :title="`${row.name}: ${formatNumber(row.count)}`"
        ></span>
      </div>
      <p v-else class="muted2 lt-empty">Chưa có thành viên nào được tính XP.</p>
      <ul class="lt-legend">
        <li v-for="row in rows" :key="row.key">
          <span class="lt-dot" :style="{ background: row.color }"></span>
          <span class="lt-name">{{ row.name }}</span>
          <span class="muted2">Lv {{ row.minLevel }}+</span>
          <strong class="lt-count">{{ formatNumber(row.count) }}</strong>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.lt-card { display: grid; gap: 14px; }
.lt-title { margin: 0; font-size: 15px; }
.lt-bar { display: flex; height: 14px; border-radius: 99px; overflow: hidden; gap: 2px; background: var(--surface-container-high); }
.lt-seg { min-width: 6px; transition: flex-grow .3s ease; }
.lt-empty { margin: 0; font-size: 13px; }
.lt-legend { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px 16px; }
.lt-legend li { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.lt-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
.lt-name { font-weight: 600; }
.lt-count { margin-left: auto; font-variant-numeric: tabular-nums; }
</style>
