<script setup>
import { computed } from 'vue';

// Biểu đồ đường mini bằng SVG thuần (không thêm thư viện). Dữ liệu null/NaN được bỏ qua.
const props = defineProps({
  values: { type: Array, default: () => [] },
  min: { type: Number, default: 0 },
  max: { type: Number, default: 100 },
  width: { type: Number, default: 240 },
  height: { type: Number, default: 56 },
  color: { type: String, default: 'var(--primary)' },
  label: { type: String, default: 'Biểu đồ xu hướng' },
});

const points = computed(() => {
  const data = props.values.map(Number).filter((value) => Number.isFinite(value));
  if (data.length < 2) return [];
  const span = Math.max(1e-9, props.max - props.min);
  const step = props.width / (data.length - 1);
  return data.map((value, index) => {
    const clamped = Math.min(props.max, Math.max(props.min, value));
    return [index * step, props.height - ((clamped - props.min) / span) * (props.height - 4) - 2];
  });
});

const linePath = computed(() => points.value.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
const areaPath = computed(() => (points.value.length
  ? `${linePath.value} L${props.width},${props.height} L0,${props.height} Z`
  : ''));
const gradientId = `spark-${Math.random().toString(36).slice(2, 9)}`;
</script>

<template>
  <svg
    class="sparkline"
    :viewBox="`0 0 ${width} ${height}`"
    preserveAspectRatio="none"
    role="img"
    :aria-label="label"
  >
    <defs>
      <linearGradient :id="gradientId" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" :stop-color="color" stop-opacity="0.35" />
        <stop offset="100%" :stop-color="color" stop-opacity="0" />
      </linearGradient>
    </defs>
    <template v-if="points.length">
      <path :d="areaPath" :fill="`url(#${gradientId})`" />
      <path :d="linePath" fill="none" :stroke="color" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
    </template>
    <text v-else x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" class="sparkline-empty">Đang thu thập dữ liệu…</text>
  </svg>
</template>
