<script setup>
import { computed } from 'vue';
import { attendanceSummary } from '../../utils/meetingMeta';

// Thanh tỷ lệ điểm danh: có mặt / xin phép / vắng / chờ.
const props = defineProps({
  attendees: { type: Array, default: () => [] },
  compact: { type: Boolean, default: false },
});

const summary = computed(() => attendanceSummary(props.attendees));
const segments = computed(() => [
  { key: 'present', label: 'Có mặt', tone: 'ok', count: summary.value.present },
  { key: 'excused', label: 'Xin phép', tone: 'warn', count: summary.value.excused },
  { key: 'absent', label: 'Vắng', tone: 'danger', count: summary.value.absent },
  { key: 'pending', label: 'Chờ', tone: 'idle', count: summary.value.pending },
]);
const ariaLabel = computed(() => (summary.value.total
  ? `Điểm danh: ${segments.value.map((s) => `${s.count} ${s.label.toLowerCase()}`).join(', ')}`
  : 'Chưa có người tham gia'));
</script>

<template>
  <div class="att-bar" :class="{ compact }">
    <div class="att-track" role="img" :aria-label="ariaLabel">
      <template v-if="summary.total">
        <span
          v-for="seg in segments"
          v-show="seg.count"
          :key="seg.key"
          class="att-seg"
          :class="`tone-${seg.tone}`"
          :style="{ width: `${(seg.count / summary.total) * 100}%` }"
        ></span>
      </template>
    </div>
    <ul class="att-legend">
      <li v-for="seg in segments" :key="seg.key">
        <span class="att-dot" :class="`tone-${seg.tone}`" aria-hidden="true"></span>{{ seg.label }} <strong>{{ seg.count }}</strong>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.att-bar { display: grid; gap: 8px; }
.att-track { display: flex; height: 8px; overflow: hidden; border-radius: 999px; background: var(--surface-container-high); }
.compact .att-track { height: 6px; }
.att-seg { height: 100%; transition: width 0.3s ease; }
.tone-ok { background: var(--success-2); }
.tone-warn { background: var(--warning-2); }
.tone-danger { background: var(--error); }
.tone-idle { background: var(--outline); }
.att-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; padding: 0; list-style: none; font-size: 12px; color: var(--on-surface-variant); }
.att-legend li { display: inline-flex; align-items: center; gap: 5px; }
.att-legend strong { color: var(--on-surface); }
.att-dot { width: 8px; height: 8px; border-radius: 50%; }
</style>
